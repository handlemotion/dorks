import { PluginFormSheetContent, type PluginFormSheetContentProps } from "@/components/plugins/PluginSheets";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function PluginFormSheetScreen() {
  const props = useSheetProps<PluginFormSheetContentProps>("pluginForm");
  const dismiss = useSheetRouteLifecycle("pluginForm", props?.onClose);
  if (!props) return null;
  return <PluginFormSheetContent {...props} onClose={dismiss} />;
}
