import { lazy, Suspense, useMemo } from "react";
import { ScreenLoading } from "@/components/ScreenLoading";
import { loadEditConnectionFlow } from "@/features/onboarding";
import type { ConnectionSummary } from "@/lib/types";
import { editActions } from "./edit-connection";
import { finishEdit } from "./finish-edit";
import { useSession } from "./session";
import { useAutoLock } from "./useAutoLock";

const EditConnectionFlow = lazy(loadEditConnectionFlow);

/** Edit connection, in place of the app until it is saved or cancelled. The keys stay open, so auto-lock stays on. */
export default function EditConnectionScreen({ connection }: { connection: ConnectionSummary }) {
  useAutoLock();
  const actions = useMemo(() => editActions(connection), [connection]);
  return (
    <div className="cf-root min-h-dvh">
      <div className="cf-app flex min-h-dvh flex-col bg-app text-fg">
        <Suspense fallback={<ScreenLoading />}>
          <EditConnectionFlow
            connection={connection}
            actions={actions}
            onCancel={() => { useSession.getState().stopEditing(); }}
            onDone={(result) => { void finishEdit(connection, result); }}
          />
        </Suspense>
      </div>
    </div>
  );
}
