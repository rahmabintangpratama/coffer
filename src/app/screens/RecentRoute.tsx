import { RecentScreen } from "@/features/library";
import type { ConnectionSummary } from "@/lib/types";
import { notifyToast } from "../toast";

/** Connects the Recent page (FR-81) to the app's toast store. */
export default function RecentRoute({ connection }: { connection: ConnectionSummary }) {
  return <RecentScreen connection={connection} notify={notifyToast} />;
}
