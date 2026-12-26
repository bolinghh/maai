"""Optional Japanese MangaOCR ONNX (ViT encoder + autoregressive decoder) inference."""
import re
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
    text = re.sub("[～〜]", "ー", text) if False else text
    return text.strip()


def _preprocess_crop(rgb):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    gray_rgb = cv2.cvtColor(gray, cv2.COLOR_GRAY2RGB)
    resized = cv2.resize(gray_rgb, (224, 224), interpolation=cv2.INTER_LINEAR)
    arr = resized.astype(np.float32) / 255.0
    arr = (arr - 0.5) / 0.5
    return np.ascontiguousarray(arr.transpose(2, 0, 1)[None], dtype=np.float32)


class MangaOcrRuntime:
    """Thread-safe holder for MangaOCR encoder, decoder, and vocabulary."""

    def __init__(self, encoder_session, decoder_session, vocab):
        self.encoder = encoder_session
        self.decoder = decoder_session
        self.vocab = vocab
        self.cls_id = vocab.index("[CLS]") if "[CLS]" in vocab else 2
        self.sep_id = vocab.index("[SEP]") if "[SEP]" in vocab else 3
        self.pad_id = vocab.index("[PAD]") if "[PAD]" in vocab else 0
        self._dec_input_names = [inp.name for inp in decoder_session.get_inputs()]
        self._dec_input_meta = {inp.name: inp for inp in decoder_session.get_inputs()}
        self._enc_input_name = encoder_session.get_inputs()[0].name

    def unload(self):
        self.encoder.unload()
        self.decoder.unload()

    def recognize_crop(self, rgb, max_len=120):
        if rgb is None or rgb.size == 0 or min(rgb.shape[:2]) < 2:
            return ""
        pixel_values = _preprocess_crop(rgb)
        enc_out = self.encoder.run(None, {self._enc_input_name: pixel_values})[0]
        token_ids = [self.cls_id]
        for _ in range(max_len):
            feed = self._build_decoder_feed(token_ids, enc_out)
            logits = self.decoder.run(None, feed)[0]
            next_id = int(np.argmax(logits[0, -1, :]))
            if next_id == self.sep_id or next_id == self.pad_id:
                break
            token_ids.append(next_id)
        return _decode_manga_ocr_text(token_ids[1:], self.vocab)

    def _build_decoder_feed(self, token_ids, enc_out):
        feed = {}
        ids_arr = np.asarray([token_ids], dtype=np.int64)
        for name in self._dec_input_names:
            lower = name.lower()
            if "input_ids" in lower:
                feed[name] = ids_arr
            elif "encoder_hidden" in lower:
                feed[name] = enc_out
            elif "attention_mask" in lower and "encoder" in lower:
                feed[name] = np.ones(enc_out.shape[:2], dtype=np.int64)
            elif "attention_mask" in lower:
                feed[name] = np.ones_like(ids_arr, dtype=np.int64)
            elif "use_cache" in lower:
                feed[name] = np.asarray([False], dtype=bool)
            elif "past_key_values" in lower:
                meta = self._dec_input_meta[name]
                shape = [dim if isinstance(dim, int) and dim > 0 else (1 if idx == 0 else (0 if idx == 2 else 12)) for idx, dim in enumerate(meta.shape or [1, 12, 0, 64])]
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
