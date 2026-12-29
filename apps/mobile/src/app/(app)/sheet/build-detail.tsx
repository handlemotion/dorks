import { BuildDetailSheetContent, type BuildDetailSheetContentProps } from "@/components/builds/BuildDetailSheet";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function BuildDetailSheetScreen() {
  const props = useSheetProps<BuildDetailSheetContentProps>("buildDetail");
  const dismiss = useSheetRouteLifecycle("buildDetail", props?.onClose);
  if (!props) return null;
  return <BuildDetailSheetContent {...props} onClose={dismiss} />;
}
