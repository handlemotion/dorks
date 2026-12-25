import { ShipSheetContent, type ShipSheetContentProps } from "@/components/ShipSheet";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function ShipSheetScreen() {
  const props = useSheetProps<ShipSheetContentProps>("ship");
  const dismiss = useSheetRouteLifecycle("ship", props?.onClose);
  if (!props) return null;
  return <ShipSheetContent {...props} onClose={dismiss} />;
}
