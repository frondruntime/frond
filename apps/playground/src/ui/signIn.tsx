// The sign-in form, shown while the session fails `SignedOut`.
import { Frond } from "@frondruntime/core";
import { useRuntime } from "@frondruntime/react";
import { useState } from "react";
import { SignIn } from "../app/session";

export function SignInForm() {
  const runtime = useRuntime();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const submit = async () => {
    if (name.trim() === "") {
      setError("Enter a name");
      return;
    }
    const outcome = await Frond.runEffect(runtime.workflow(SignIn, name));
    setError(
      outcome._tag === "Success" ? undefined : (Frond.Report.from(outcome)?.code ?? outcome._tag)
    );
  };
  return (
    <form
      className="sign-in"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h1>Sign in</h1>
      <input
        value={name}
        placeholder="Your name"
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit" disabled={name.trim() === ""}>
        Sign in
      </button>
      {error === undefined ? null : <p className="failure">{error}</p>}
    </form>
  );
}
