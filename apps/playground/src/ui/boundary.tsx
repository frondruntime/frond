// The app's own error boundary: Frond ships none. Its fallback retries the node a hook threw for.
import { handleOf } from "@frondruntime/react";
import { Effect } from "effect";
import { Component, type ReactNode } from "react";

interface State {
  readonly error: unknown;
}

export class Boundary extends Component<{ readonly children: ReactNode }, State> {
  override state: State = { error: undefined };

  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }

  override render() {
    if (this.state.error === undefined) {
      return this.props.children;
    }
    return <Retry error={this.state.error} reset={() => this.setState({ error: undefined })} />;
  }
}

function Retry({ error, reset }: { readonly error: unknown; readonly reset: () => void }) {
  const handle = handleOf(error);
  if (handle === undefined) {
    return <p className="failure">Something went wrong: {String(error)}</p>;
  }
  const retry = async () => {
    await Effect.runPromise(handle.retry);
    reset();
  };
  return (
    <p className="failure">
      Could not load this part of the app.{" "}
      <button type="button" onClick={retry}>
        Retry
      </button>
    </p>
  );
}
