"""Optional Japanese MangaOCR ONNX (ViT encoder + KV-cached autoregressive decoder) inference."""
import threading
import cv2
import numpy as np
import ocr_models
import ocr_providers


def _decode_manga_ocr_text(tokens, vocab):
    parts = []
    for tid in tokens:
        if 0 <= tid < len(vocab):
            tok = vocab[tid]
        else:
            continue
        if tok in ("[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]"):
            continue
        if tok.startswith("##"):
            parts.append(tok[2:])
        else:
            parts.append(tok)
    text = "".join(parts)
    text = "".join(text.split())
    text = text.replace("…", "...").replace("・", "·")
    return text.strip()


def _preprocess_crop(rgb):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    gray_rgb = cv2.cvtColor(gray, cv2.COLOR_GRAY2RGB)
    resized = cv2.resize(gray_rgb, (224, 224), interpolation=cv2.INTER_LINEAR)
    arr = resized.astype(np.float32) * (1.0 / 127.5) - 1.0
    return np.ascontiguousarray(arr.transpose(2, 0, 1)[None], dtype=np.float32)


class MangaOcrRuntime:
    """Thread-safe holder for MangaOCR encoder, decoder (with KV-cache), and vocabulary."""

    def __init__(self, encoder_session, decoder_session, vocab):
        self.encoder = encoder_session
        self.decoder = decoder_session
        self.vocab = vocab
        self.cls_id = vocab.index("[CLS]") if "[CLS]" in vocab else 2
        self.sep_id = vocab.index("[SEP]") if "[SEP]" in vocab else 3
        self.pad_id = vocab.index("[PAD]") if "[PAD]" in vocab else 0
        self._dec_input_names = [inp.name for inp in decoder_session.get_inputs()]
        self._dec_input_meta = {inp.name: inp for inp in decoder_session.get_inputs()}
        self._dec_output_names = [out.name for out in decoder_session.get_outputs()]
        self._enc_input_name = encoder_session.get_inputs()[0].name
        self._past_names = [n for n in self._dec_input_names if "past_key_values" in n.lower()]
        self._present_indices = [
            idx for idx, n in enumerate(self._dec_output_names) if "present" in n.lower()
        ]
        self._supports_kv_cache = bool(
            self._past_names and len(self._present_indices) == len(self._past_names)
        )

    def unload(self):
        self.encoder.unload()
        self.decoder.unload()

    def _decode_from_enc(self, enc_out, max_len=120):
        token_ids = [self.cls_id]
        past_values = None
        use_kv = self._supports_kv_cache
        for step in range(max_len):
            feed = self._build_decoder_feed(token_ids, enc_out, past_values if use_kv else None, use_kv)
            try:
                outputs = self.decoder.run(None, feed)
            except Exception:
                if use_kv:
                    # Graceful fallback if a custom exported ONNX model does not support dynamic KV-cache.
                    use_kv = False
                    self._supports_kv_cache = False
                    past_values = None
                    feed = self._build_decoder_feed(token_ids, enc_out, None, False)
                    outputs = self.decoder.run(None, feed)
                else:
                    raise
            logits = outputs[0]
            next_id = int(np.argmax(logits[0, -1, :]))
            if next_id == self.sep_id or next_id == self.pad_id:
                break
            token_ids.append(next_id)
            if use_kv:
                next_past = {}
                for p_name, out_idx in zip(self._past_names, self._present_indices):
                    arr = outputs[out_idx]
                    # On step 0 cross-attention K/V are produced; on subsequent steps merged models
                    # may keep them valid or return empty tensors for encoder KV — preserve step-0 encoder KV if empty.
                    if (
                        past_values is not None
                        and "encoder" in p_name.lower()
                        and arr.size == 0
                        and p_name in past_values
                    ):
                        next_past[p_name] = past_values[p_name]
                    else:
                        next_past[p_name] = arr
                past_values = next_past
        return _decode_manga_ocr_text(token_ids[1:], self.vocab)

    def recognize_crop(self, rgb, max_len=120):
        if rgb is None or rgb.size == 0 or min(rgb.shape[:2]) < 2:
            return ""
        pixel_values = _preprocess_crop(rgb)
        enc_out = self.encoder.run(None, {self._enc_input_name: pixel_values})[0]
        return self._decode_from_enc(enc_out, max_len=max_len)

    def recognize_crops(self, crops, batch_size=8, max_len=120):
        """Batch ViT encoder inference across crops, then decode each bubble with KV-cache."""
        results = [""] * len(crops)
        valid_indices = []
        tensors = []
        for idx, rgb in enumerate(crops):
            if rgb is None or rgb.size == 0 or min(rgb.shape[:2]) < 2:
                continue
            valid_indices.append(idx)
            tensors.append(_preprocess_crop(rgb))
        if not tensors:
            return results

        step_size = max(1, int(batch_size))
        for start in range(0, len(tensors), step_size):
            chunk_tensors = tensors[start:start + step_size]
            chunk_indices = valid_indices[start:start + step_size]
            if len(chunk_tensors) == 1:
                enc_batch = self.encoder.run(None, {self._enc_input_name: chunk_tensors[0]})[0]
                results[chunk_indices[0]] = self._decode_from_enc(enc_batch, max_len=max_len)
                continue
            try:
                batch_in = np.concatenate(chunk_tensors, axis=0)
                enc_batch = self.encoder.run(None, {self._enc_input_name: batch_in})[0]
                for local_i, orig_idx in enumerate(chunk_indices):
                    results[orig_idx] = self._decode_from_enc(enc_batch[local_i:local_i + 1], max_len=max_len)
            except Exception:
                # Fallback to batch=1 if ONNX encoder has static batch_size=1.
                for tensor, orig_idx in zip(chunk_tensors, chunk_indices):
                    enc_one = self.encoder.run(None, {self._enc_input_name: tensor})[0]
                    results[orig_idx] = self._decode_from_enc(enc_one, max_len=max_len)
        return results

    def _build_decoder_feed(self, token_ids, enc_out, past_values=None, use_cache=False):
        feed = {}
        active_ids = [token_ids[-1]] if (use_cache and past_values is not None) else token_ids
        ids_arr = np.asarray([active_ids], dtype=np.int64)
        for name in self._dec_input_names:
            lower = name.lower()
            if "input_ids" in lower:
                feed[name] = ids_arr
            elif "encoder_hidden" in lower:
                feed[name] = enc_out
            elif "attention_mask" in lower and "encoder" in lower:
                feed[name] = np.ones(enc_out.shape[:2], dtype=np.int64)
            elif "attention_mask" in lower:
                feed[name] = np.ones((1, len(token_ids)), dtype=np.int64)
            elif "use_cache" in lower:
                feed[name] = np.asarray([bool(use_cache and past_values is not None)], dtype=bool)
            elif "past_key_values" in lower:
                if past_values is not None and name in past_values:
                    feed[name] = past_values[name]
                else:
                    meta = self._dec_input_meta[name]
                    shape = [
                        dim if isinstance(dim, int) and dim > 0 else (1 if idx == 0 else (0 if idx == 2 else 12))
                        for idx, dim in enumerate(meta.shape or [1, 12, 0, 64])
                    ]
                    if len(shape) == 4 and shape[3] == 12:
                        shape[3] = 64
                    feed[name] = np.zeros(shape, dtype=np.float32)
        return feed


class _MangaOcrCache:
    def __init__(self):
        self._lock = threading.Lock()
        self._runtime = None
        self._mode = None
        ocr_models.register_unload_callback("manga_ocr", self.unload)

    def unload(self):
        with self._lock:
            if self._runtime is not None:
                self._runtime.unload()
            self._runtime = None
            self._mode = None

    def get(self, execution_provider="auto"):
        if not ocr_models.is_pack_installed("manga_ocr"):
            return None
        mode = execution_provider if execution_provider in ("auto", "gpu", "cpu") else "auto"
        with self._lock:
            if self._runtime is not None and self._mode == mode:
                return self._runtime
            if not ocr_models.verify_pack_sha256("manga_ocr"):
                return None
            files = ocr_models.pack_file_paths("manga_ocr")
            enc_path = str(files["encoder"])
            dec_path = str(files["decoder"])
            vocab_path = files["vocab"]
            vocab = vocab_path.read_text(encoding="utf-8").splitlines()
            enc_sess, _ = ocr_providers.create_ort_session(enc_path, mode=mode, inter_threads=1)
            dec_sess, _ = ocr_providers.create_ort_session(dec_path, mode=mode, inter_threads=1)
            self._runtime = MangaOcrRuntime(enc_sess, dec_sess, vocab)
            self._mode = mode
            return self._runtime


_MANGA_OCR_CACHE = _MangaOcrCache()
unload_manga_ocr_session = _MANGA_OCR_CACHE.unload
get_manga_ocr_session = _MANGA_OCR_CACHE.get


def crop_axis_aligned(rgb, box):
    h, w = rgb.shape[:2]
    xs = box[:, 0]
    ys = box[:, 1]
    x1 = max(0, int(np.floor(np.min(xs))) - 4)
    y1 = max(0, int(np.floor(np.min(ys))) - 4)
    x2 = min(w, int(np.ceil(np.max(xs))) + 5)
    y2 = min(h, int(np.ceil(np.max(ys))) + 5)
    if x2 - x1 < 2 or y2 - y1 < 2:
        return None
    return np.ascontiguousarray(rgb[y1:y2, x1:x2])
