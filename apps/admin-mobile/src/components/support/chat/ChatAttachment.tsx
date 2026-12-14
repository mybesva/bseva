import { Ionicons } from "@expo/vector-icons";
import { TOKEN_KEY } from "@bseva/tokens";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { resolveApiBase } from "@/services/api";
import { downloadAuthorizedFile } from "@/utils/files";
import { attachmentPath, CHAT_COLORS } from "./helpers";
import type { ChatAttachment as Attachment } from "./types";

type ImageSource = { uri: string; headers?: Record<string, string> };

/** Image source that carries the Bearer token; built once per url so polling doesn't re-download. */
function useAuthorizedSource(path: string): ImageSource | null {
  const [src, setSrc] = useState<ImageSource | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const token = await SecureStore.getItemAsync(TOKEN_KEY);
      if (!alive) return;
      setSrc({
        uri: `${resolveApiBase()}/api/v1${path}`,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    })();
    return () => {
      alive = false;
    };
  }, [path]);
  return src;
}

function sizeLabel(size?: number | null) {
  if (!size) return "";
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function ImageAttachment({ path, name }: { path: string; name: string }) {
  const src = useAuthorizedSource(path);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  if (failed) return <FileRow path={path} name={name} type="image/jpeg" />;
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="imagebutton"
        accessibilityLabel={`Open ${name}`}
        style={{ width: 200, height: 150, borderRadius: 10, overflow: "hidden", backgroundColor: "#F3F4F6" }}
      >
        {src ? (
          <Image source={src} style={{ width: "100%", height: "100%" }} resizeMode="cover" onError={() => setFailed(true)} />
        ) : (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <ActivityIndicator color={CHAT_COLORS.grey} />
          </View>
        )}
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.92)" }}>
          <SafeAreaView edges={["top"]} style={{ flexDirection: "row", justifyContent: "space-between", padding: 12 }}>
            <Text style={{ color: "#fff", flex: 1, fontWeight: "600" }} numberOfLines={1}>
              {name}
            </Text>
            <Pressable onPress={() => setOpen(false)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={28} color="#fff" />
            </Pressable>
          </SafeAreaView>
          {src ? <Image source={src} style={{ flex: 1 }} resizeMode="contain" /> : null}
        </View>
      </Modal>
    </>
  );
}

function FileRow({ path, name, type, size, dark }: { path: string; name: string; type: string; size?: number | null; dark?: boolean }) {
  const [busy, setBusy] = useState(false);
  const fg = dark ? "#fff" : "#111827";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}`}
      disabled={busy}
      onPress={() =>
        void (async () => {
          setBusy(true);
          try {
            const safe = name.replace(/[^\w.\-]+/g, "_") || "attachment";
            await downloadAuthorizedFile(path, safe, type);
          } catch (e: unknown) {
            Alert.alert("Could not open file", e instanceof Error ? e.message : "Download failed");
          } finally {
            setBusy(false);
          }
        })()
      }
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 10,
        backgroundColor: dark ? "rgba(255,255,255,0.12)" : "#F3F4F6",
        minWidth: 180,
      }}
    >
      <Ionicons name={type.includes("pdf") ? "document-text" : "document-attach"} size={26} color={dark ? "#fff" : CHAT_COLORS.danger} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: fg, fontWeight: "600", fontSize: 13 }} numberOfLines={1}>
          {name}
        </Text>
        <Text style={{ color: dark ? "rgba(255,255,255,0.7)" : CHAT_COLORS.grey, fontSize: 11 }}>
          {[type.includes("pdf") ? "PDF" : "File", sizeLabel(size)].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {busy ? <ActivityIndicator color={fg} /> : <Ionicons name="download-outline" size={18} color={fg} />}
    </Pressable>
  );
}

export function ChatAttachment({ attachment, dark }: { attachment: Attachment; dark?: boolean }) {
  const path = attachmentPath(attachment.url);
  if (!path) return null;
  const name = attachment.name || "attachment";
  const type = String(attachment.type || "application/octet-stream");
  if (type.startsWith("image/")) return <ImageAttachment path={path} name={name} />;
  return <FileRow path={path} name={name} type={type} size={attachment.size} dark={dark} />;
}
