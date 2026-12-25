import { WorkspaceSheetContent, type WorkspaceSheetContentProps } from "@/components/WorkspaceSheet";
import { useSheetProps, useSheetRouteLifecycle } from "@/lib/sheetStore";

export default function WorkspaceSheetScreen() {
  const props = useSheetProps<WorkspaceSheetContentProps>("workspace");
  const dismiss = useSheetRouteLifecycle("workspace", props?.onClose);
  if (!props) return null;
  return <WorkspaceSheetContent {...props} onClose={dismiss} />;
}
