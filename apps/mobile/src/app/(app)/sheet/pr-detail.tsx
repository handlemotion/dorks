import { PrDetailSheetContent, type PrDetailSheetContentProps } from "@/components/PrsTabPage";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function PrDetailSheetScreen() {
  const props = useSheetProps<PrDetailSheetContentProps>("prDetail");
  const dismiss = useSheetRouteLifecycle("prDetail", props?.onClose);
  if (!props) return null;
  return <PrDetailSheetContent {...props} onClose={dismiss} />;
}
