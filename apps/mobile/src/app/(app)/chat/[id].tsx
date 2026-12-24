import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { useColors } from "@/lib/theme";

/**
 * Every chat (dork or worker) now renders in the unified White Island shell on Home (app/(app)/index.tsx),
 * so deep links to `/chat/[id]` select that chat in Home directly.
 */
export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const c = useColors();
  useEffect(() => {
    router.dismissTo({ pathname: "/", params: { dork: id } });
  }, [id, router]);
  return <View style={{ flex: 1, backgroundColor: c.shell }} />;
}
