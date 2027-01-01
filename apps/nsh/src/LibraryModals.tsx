import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { BookRecord, OrganizeOp, OrganizeResultItem } from "./types";
import { callNative } from "./types";
import {
  focusRingStyle,
  FONT_SANS,
  MOTION_INTERACTIVE,
  TABULAR_NUMS,
  type ThemeTokens,
} from "./theme";
import { MaaiIcon } from "./Icons";

function sanitizeSegment(raw: string): string {
  return (
    raw
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.+$/g, "")
      .slice(0, 90) || "未命名"
  );
}

function dirnameOf(p: string): string {
  const norm = p.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = norm.lastIndexOf("/");
  if (idx <= 0) return p;
  return p.slice(0, idx);
}

function extOf(p: string): string {
  const base = p.replace(/\\/g, "/").split("/").pop() || "";
  const idx = base.lastIndexOf(".");
  return idx > 0 ? base.slice(idx) : "";
}

function padNum(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function BatchEditModal(props: {
  theme: () => ThemeTokens;
  selectedIds: () => string[];
  onClose: () => void;
  onDone: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const t = () => props.theme();
  const series = signal("");
  const author = signal("");
  const addTags = signal("");
  const removeTags = signal("");
  const busy = signal(false);

  const apply = async () => {
    const ids = props.selectedIds();
    if (!ids.length || busy()) return;
    busy.set(true);
    try {
      const payload: Record<string, unknown> = {
        ids,
        addTags: addTags()
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
        removeTags: removeTags()
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
      if (series().trim()) payload.series = series().trim();
      if (author().trim()) payload.author = author().trim();
      const res = await callNative<{ updated: number }>("batch_update_books", payload);
      await props.onDone();
      props.onToast(`已批量更新 ${res.updated} 本漫画`);
      props.onClose();
    } catch (err) {
      props.onToast(`批量更新失败：${String(err)}`);
    } finally {
      busy.set(false);
    }
  };

  return (
    <View
      onPress={props.onClose}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: t().scrim,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <View
        onPress={() => {}}
        style={{
          width: "100%",
          maxWidth: 520,
          borderRadius: 16,
          backgroundColor: t().surface1,
          borderWidth: 1,
          borderColor: t().borderStrong,
          boxShadow: t().shadowOverlay,
          padding: 20,
          gap: 16,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
            <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
              批量编辑元数据
            </Text>
            <Text
              style={{
                fontSize: 12,
                color: t().textMuted,
                fontFamily: FONT_SANS,
                fontVariant: TABULAR_NUMS,
              }}
            >
              {`已选 ${props.selectedIds().length} 本`}
            </Text>
          </View>
          <ModalCloseBtn theme={t} onPress={props.onClose} />
        </View>

        <Text style={{ fontSize: 13, lineHeight: 20, color: t().textSecondary, fontFamily: FONT_SANS }}>
          留空的字段将保持各书目原值不变；多个标签请用逗号分隔。
        </Text>

        <ModalInput
          theme={t}
          label="所属系列 / 合集名"
          value={series}
          onChange={(v) => series.set(v)}
          placeholder="例如：灌篮高手（留空不修改）"
        />
        <ModalInput
          theme={t}
          label="作者"
          value={author}
          onChange={(v) => author.set(v)}
          placeholder="例如：井上雄彦（留空不修改）"
        />
        <ModalInput
          theme={t}
          label="追加标签"
          value={addTags}
          onChange={(v) => addTags.set(v)}
          placeholder="例如：热血, 完结"
        />
        <ModalInput
          theme={t}
          label="移除标签"
          value={removeTags}
          onChange={(v) => removeTags.set(v)}
          placeholder="输入要批量移除的标签"
        />

        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
          <ModalBtn theme={t} label="取消" onPress={props.onClose} />
          <ModalBtn
            theme={t}
            accent
            disabled={busy()}
            label={busy() ? "应用中..." : "应用批量修改"}
            onPress={() => void apply()}
          />
        </View>
      </View>
    </View>
  );
}

const PREVIEW_LIMIT = 120;

export function OrganizeLibraryModal(props: {
  theme: () => ThemeTokens;
  books: () => BookRecord[];
  onClose: () => void;
  onDone: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const t = () => props.theme();
  const mode = signal<"series-folder" | "flat-rename">("series-folder");
  const busy = signal(false);
  const lastUndoOps = signal<OrganizeOp[]>([]);
  const resultSummary = signal("");

  const localBooks = computed(() =>
    props.books().filter((b) => b.sourceType === "local-file" || b.sourceType === "local-dir")
  );

  const previewOps = computed<OrganizeOp[]>(() => {
    const bySeries = new Map<string, BookRecord[]>();
    for (const b of localBooks()) {
      const key = (b.series || "").trim() || sanitizeSegment(b.title);
      const list = bySeries.get(key) ?? [];
      list.push(b);
      bySeries.set(key, list);
    }

    const ops: OrganizeOp[] = [];
    for (const [seriesName, list] of bySeries.entries()) {
      const sorted = [...list].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
      const safeSeries = sanitizeSegment(seriesName);
      sorted.forEach((b, idx) => {
        const sep = b.sourcePath.includes("\\") ? "\\" : "/";
        const isDir = b.sourceType === "local-dir";
        const parent = dirnameOf(b.sourcePath);
        const ext = isDir ? "" : extOf(b.sourcePath);
        const volLabel = sorted.length > 1 ? `${safeSeries} Vol.${padNum(idx + 1)}` : safeSeries;
        const targetName = `${sanitizeSegment(volLabel)}${ext}`;

        let newPath: string;
        if (mode() === "series-folder") {
          const parentBase = parent.replace(/\\/g, "/").split("/").pop() || "";
          const targetDir =
            parentBase.toLowerCase() === safeSeries.toLowerCase()
              ? parent
              : `${parent}${sep}${safeSeries}`;
          newPath = `${targetDir}${sep}${targetName}`;
        } else {
          newPath = `${parent}${sep}${targetName}`;
        }

        if (newPath.toLowerCase() !== b.sourcePath.toLowerCase()) {
          ops.push({
            comicId: b.id,
            oldPath: b.sourcePath,
            newPath,
            isDir,
          });
        }
      });
    }
    return ops;
  });

  const execute = async () => {
    const ops = previewOps();
    if (!ops.length || busy()) return;
    busy.set(true);
    resultSummary.set("");
    try {
      const results = await callNative<OrganizeResultItem[]>("organize_files", { ops });
      const okItems = results.filter((r) => r.ok);
      const failItems = results.filter((r) => !r.ok);
      if (okItems.length > 0) {
        const undo: OrganizeOp[] = okItems.map((r) => {
          const orig = ops.find((o) => o.comicId === r.comicId);
          return {
            comicId: r.comicId,
            oldPath: r.newPath,
            newPath: r.oldPath,
            isDir: orig?.isDir ?? false,
          };
        });
        lastUndoOps.set(undo);
      }
      await props.onDone();
      const msg = failItems.length
        ? `整理完成：成功 ${okItems.length} 项，跳过或失败 ${failItems.length} 项（${failItems[0]?.error || ""}）`
        : `整理完成：成功规范化 ${okItems.length} 项文件或目录`;
      resultSummary.set(msg);
      props.onToast(msg);
    } catch (err) {
      props.onToast(`整理失败：${String(err)}`);
    } finally {
      busy.set(false);
    }
  };

  const undoLast = async () => {
    const ops = lastUndoOps();
    if (!ops.length || busy()) return;
    busy.set(true);
    try {
      const results = await callNative<OrganizeResultItem[]>("organize_files", { ops });
      const okCount = results.filter((r) => r.ok).length;
      lastUndoOps.set([]);
      await props.onDone();
      const msg = `已撤销上次整理，还原 ${okCount} 项路径`;
      resultSummary.set(msg);
      props.onToast(msg);
    } catch (err) {
      props.onToast(`撤销失败：${String(err)}`);
    } finally {
      busy.set(false);
    }
  };

  return (
    <View
      onPress={props.onClose}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: t().scrim,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <View
        onPress={() => {}}
        style={{
          width: "100%",
          maxWidth: 760,
          height: 620,
          borderRadius: 16,
          backgroundColor: t().surface1,
          borderWidth: 1,
          borderColor: t().borderStrong,
          boxShadow: t().shadowOverlay,
          overflow: "hidden",
        }}
      >
        {/* Header */}
        <View
          style={{
            paddingLeft: 20,
            paddingRight: 20,
            paddingTop: 16,
            paddingBottom: 16,
            borderBottomWidth: 1,
            borderColor: t().borderHairline,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
            <Text style={{ fontSize: 18, fontWeight: "600", color: t().textPrimary, fontFamily: FONT_SANS }}>
              批量整理与重命名
            </Text>
            <Text
              style={{
                fontSize: 12,
                color: t().textMuted,
                fontFamily: FONT_SANS,
                fontVariant: TABULAR_NUMS,
              }}
            >
              {`待变更 ${previewOps().length} / 共 ${localBooks().length} 本`}
            </Text>
          </View>
          <ModalCloseBtn theme={t} onPress={props.onClose} />
        </View>

        {/* Rule selector */}
        <View
          style={{
            paddingLeft: 20,
            paddingRight: 20,
            paddingTop: 12,
            paddingBottom: 12,
            borderBottomWidth: 1,
            borderColor: t().borderHairline,
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <RuleBtn
              theme={t}
              active={mode() === "series-folder"}
              label="按系列建子目录（系列名/系列名 Vol.01）"
              onPress={() => mode.set("series-folder")}
            />
            <RuleBtn
              theme={t}
              active={mode() === "flat-rename"}
              label="原地规范重命名（系列名 Vol.01）"
              onPress={() => mode.set("flat-rename")}
            />
          </View>
          <If when={resultSummary()}>
            <Text style={{ fontSize: 12, fontWeight: "500", color: t().accentText, fontFamily: FONT_SANS }}>
              {resultSummary()}
            </Text>
          </If>
        </View>

        {/* Preview list */}
        <Scroll style={{ flex: 1 }}>
          <View style={{ padding: 20, gap: 8 }}>
            <If when={previewOps().length === 0}>
              <View style={{ paddingTop: 40, paddingBottom: 40, alignItems: "center" }}>
                <Text style={{ fontSize: 13, color: t().textSecondary, fontFamily: FONT_SANS }}>
                  当前所选书目的文件名均已符合规范，无需移动或重命名。
                </Text>
              </View>
            </If>
            <Each of={previewOps().slice(0, PREVIEW_LIMIT)} key={(o) => o.comicId}>
              {(op) => (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    backgroundColor: t().surface2,
                    borderWidth: 1,
                    borderColor: t().borderHairline,
                    gap: 4,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      color: t().textMuted,
                      fontFamily: FONT_SANS,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {`原：${op().oldPath}`}
                  </Text>
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "500",
                      color: t().textPrimary,
                      fontFamily: FONT_SANS,
                      numberOfLines: 1,
                      textOverflow: "ellipsis",
                    }}
                  >
                    {`新：${op().newPath}`}
                  </Text>
                </View>
              )}
            </Each>
            <If when={previewOps().length > PREVIEW_LIMIT}>
              <Text
                style={{
                  fontSize: 12,
                  color: t().textMuted,
                  fontFamily: FONT_SANS,
                  fontVariant: TABULAR_NUMS,
                  paddingTop: 4,
                }}
              >
                {`已预览前 ${PREVIEW_LIMIT} 项，其余 ${previewOps().length - PREVIEW_LIMIT} 项将在确认后一并执行。`}
              </Text>
            </If>
          </View>
        </Scroll>

        {/* Footer actions */}
        <View
          style={{
            paddingLeft: 20,
            paddingRight: 20,
            paddingTop: 12,
            paddingBottom: 12,
            borderTopWidth: 1,
            borderColor: t().borderHairline,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <If when={lastUndoOps().length > 0}>
              <ModalBtn
                theme={t}
                icon="undo"
                label="撤销上次整理"
                onPress={() => void undoLast()}
              />
            </If>
          </View>

          <View style={{ flexDirection: "row", gap: 8 }}>
            <ModalBtn theme={t} label="关闭" onPress={props.onClose} />
            <ModalBtn
              theme={t}
              accent={previewOps().length > 0}
              disabled={previewOps().length === 0 || busy()}
              label={busy() ? "整理中..." : `确认执行整理（${previewOps().length} 项）`}
              onPress={() => void execute()}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function ModalCloseBtn(props: { theme: () => ThemeTokens; onPress: () => void }) {
  const t = () => props.theme();
  const hovered = signal(false);
  const pressed = signal(false);
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => {
        hovered.set(false);
        pressed.set(false);
      }}
      onPressDown={() => pressed.set(true)}
      onPressUp={() => pressed.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        width: 32,
        height: 32,
        borderRadius: 8,
        backgroundColor: hovered() ? t().surface2 : "transparent",
        transform: pressed() ? "scale(0.96)" : "scale(1)",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <MaaiIcon name="x" size={16} hover={hovered()} color={hovered() ? t().textPrimary : t().textMuted} />
    </View>
  );
}

function ModalBtn(props: {
  theme: () => ThemeTokens;
  label: string;
  icon?: "undo";
  accent?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  const pressed = signal(false);
  return (
    <View
      onMouseEnter={() => !props.disabled && hovered.set(true)}
      onMouseLeave={() => {
        hovered.set(false);
        pressed.set(false);
      }}
      onPressDown={() => !props.disabled && pressed.set(true)}
      onPressUp={() => pressed.set(false)}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        ...MOTION_INTERACTIVE,
        cursor: props.disabled ? "not-allowed" : "pointer",
        height: 36,
        paddingLeft: props.accent ? 16 : 12,
        paddingRight: props.accent ? 16 : 12,
        borderRadius: 8,
        borderWidth: props.accent ? 0 : 1,
        borderColor: hovered() ? t().borderStrong : t().border,
        backgroundColor: props.disabled
          ? t().surface2
          : props.accent
          ? t().accent
          : hovered()
          ? t().surface2
          : t().surface1,
        opacity: props.disabled ? 0.55 : hovered() && props.accent ? 0.92 : 1,
        transform: pressed() ? "scale(0.98)" : "scale(1)",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
      }}
    >
      <If when={props.icon}>
        {(ic) => (
          <MaaiIcon
            name={ic()}
            size={16}
            hover={hovered()}
            color={props.accent ? t().accentInk : t().textSecondary}
          />
        )}
      </If>
      <Text
        style={{
          fontSize: 13,
          fontWeight: "500",
          color: props.disabled ? t().textMuted : props.accent ? t().accentInk : t().textPrimary,
          fontFamily: FONT_SANS,
          fontVariant: TABULAR_NUMS,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function RuleBtn(props: {
  theme: () => ThemeTokens;
  active: boolean;
  label: string;
  onPress: () => void;
}) {
  const t = () => props.theme();
  const hovered = signal(false);
  return (
    <View
      focusable
      focusVisibleStyle={focusRingStyle(t())}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={props.onPress}
      style={{
        ...MOTION_INTERACTIVE,
        height: 32,
        paddingLeft: 12,
        paddingRight: 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: props.active ? t().accent : hovered() ? t().borderStrong : t().border,
        backgroundColor: props.active ? t().chipActiveBg : hovered() ? t().surface2 : t().surface1,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "500",
          color: props.active ? t().chipActiveText : t().textPrimary,
          fontFamily: FONT_SANS,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function ModalInput(props: {
  theme: () => ThemeTokens;
  label: string;
  value: () => string;
  placeholder: string;
  onChange: (v: string) => void;
}) {
  const t = () => props.theme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 13, fontWeight: "500", color: t().textSecondary, fontFamily: FONT_SANS }}>
        {props.label}
      </Text>
      <Input
        value={props.value()}
        onChange={(e) => props.onChange(e.value)}
        placeholder={props.placeholder}
        style={{
          height: 36,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: t().border,
          backgroundColor: t().surface2,
          color: t().textPrimary,
          paddingLeft: 12,
          paddingRight: 12,
          fontSize: 14,
          fontFamily: FONT_SANS,
        }}
      />
    </View>
  );
}
