// Printed by docs/public/failures/failures.md.
import { Frond } from "@frondruntime/core";
import { useNodeRead, useRuntime } from "@frondruntime/react";
import { useState } from "react";
import { Session } from "./session";
import { SignIn } from "./workflows";

// #region screen
// `SignedOut` is a state of the screen, not an error: the form shows until a sign-in lands.
export function Account({ children }: { readonly children: React.ReactNode }) {
  const session = useNodeRead(Session);
  switch (session._tag) {
    case "Idle":
    case "Pending":
      return <p>Signing in</p>;
    case "Ready":
      return children;
    case "Failed":
      return session.failure._tag === "SignedOut" ? <SignInForm /> : <p>Could not sign in</p>;
    case "Defect":
      return <p>Could not sign in</p>;
  }
}

function SignInForm() {
  const runtime = useRuntime();
  const [name, setName] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void Frond.runEffect(runtime.workflow(SignIn, name));
      }}
    >
      <input aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} />
      <button type="submit" disabled={name.trim() === ""}>
        Sign in
      </button>
    </form>
  );
}
// #endregion
