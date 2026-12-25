import { PrSheetContent, type PrSheetContentProps } from "@/components/PrSheet";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function PrSheetScreen() {
  const props = useSheetProps<PrSheetContentProps>("prs");
  const dismiss = useSheetRouteLifecycle("prs", props?.onClose);
  if (!props) return null;
  return <PrSheetContent {...props} onClose={dismiss} />;
}
