import { ModelSheetContent, type ModelSheetContentProps } from "@/components/ModelSheet";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function ModelSheetScreen() {
  const props = useSheetProps<ModelSheetContentProps>("model");
  const dismiss = useSheetRouteLifecycle("model", props?.onClose);
  if (!props) return null;
  return <ModelSheetContent {...props} onClose={dismiss} />;
}
