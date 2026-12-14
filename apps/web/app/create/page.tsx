import { Suspense } from "react";
import { CreateFlow } from "../components/CreateFlow";

export default function CreatePage() {
  return (
    <Suspense fallback={<div style={{ maxWidth: 560, margin: "60px auto", textAlign: "center" }}><p className="muted">Loading…</p></div>}>
      <CreateFlow />
    </Suspense>
  );
}
