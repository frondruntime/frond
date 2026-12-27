/**
 * The one hand-written source of `skills/frond-*`: for each skill its name,
 * its trigger description, the slices of the hub (`packages/core/AGENTS.md`)
 * it prints, the `docs/public` pages whose examples it shows and those it carries, its neighbors,
 * and the
 * prompts that must and must not load it. `build.ts` writes every file of
 * those folders from this list; a sentence a skill needs goes into the hub or
 * a page, never into this file.
 */

/** Hub text: a numbered rule, or a closing section by its heading. */
export type HubSlice =
  | {
      readonly rule: number;
      /** The bullets to print by their opening words; the rule's lead always prints. */
      readonly parts?: ReadonlyArray<string>;
      readonly omit?: ReadonlyArray<string>;
    }
  | {
      readonly section: string;
      /** The blocks to print by their opening words. */
      readonly parts?: ReadonlyArray<string>;
      readonly omit?: ReadonlyArray<string>;
    };

export interface Reference {
  /** The file's name under `references/`. */
  readonly file: string;
  /** The page, relative to `docs/public`. */
  readonly page: string;
  /** The `## ` sections to carry; the whole page when left out. */
  readonly sections?: ReadonlyArray<string>;
  /** When to open a part of a page; a whole page uses its own `description`. */
  readonly when?: string;
}

export interface Skill {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** One sentence: what the skill is for. */
  readonly claim: string;
  readonly hub: ReadonlyArray<HubSlice>;
  /** Pages, relative to `docs/public`, whose `## Example` section `SKILL.md` shows after the rules. */
  readonly examples: ReadonlyArray<string>;
  readonly references: ReadonlyArray<Reference>;
  readonly neighbors: ReadonlyArray<{ readonly skill: string; readonly when: string }>;
  /** The most lines the body of `SKILL.md` may have. */
  readonly budget: number;
  readonly prompts: {
    readonly loads: ReadonlyArray<string>;
    readonly skips: ReadonlyArray<{ readonly prompt: string; readonly expected: string }>;
  };
}

const neighbor = {
  overview: {
    skill: "frond-overview",
    when: "finding where a call lives, starting a runtime, or the terms Frond uses",
  },
  nodes: {
    skill: "frond-nodes",
    when: "declaring a node class, its key, its acquire, its dependencies, or its params and refresh",
  },
  work: {
    skill: "frond-operations-and-workflows",
    when: "changing a node's state with an operation, live work and channels, validity, or a workflow over several nodes",
  },
  failures: {
    skill: "frond-failures-and-cleanup",
    when: "a failure, a retry, a timeout, an error tag, or closing what an acquire opened",
  },
  react: {
    skill: "frond-react",
    when: "a React component that reads nodes or calls their operations",
  },
  tools: {
    skill: "frond-testing-and-tools",
    when: "a test with a test runtime and fakes, or reports and events read in code",
  },
  hub: {
    skill: "frond-hub",
    when: "seeing and driving the running app through the hub while building it or in an end-to-end run",
  },
} as const;

export const skills: ReadonlyArray<Skill> = [
  {
    name: "frond-overview",
    title: "Frond overview: where each call lives",
    description:
      "Use first for any work with Frond (@frondruntime/core): where each call lives, the rules every body follows (one runtime per realm, a timeout on every body, journal-staged writes), and which skill covers each task. Then the task's skill, such as frond-nodes, or frond-hub for the running app.",
    claim:
      "Maps the whole runtime: each module and what it hands out, the three rules every body follows, and the call and the skill for each kind of task.",
    hub: [
      { rule: 1 },
      { rule: 2 },
      { rule: 3 },
      { section: "Where each call lives" },
      { section: "Which body does the work" },
      { section: "Write this instead" },
    ],
    examples: ["work/choosing.md"],
    references: [
      { file: "start.md", page: "start/index.md" },
      { file: "why.md", page: "start/why.md" },
      { file: "skills.md", page: "start/skills.md" },
      { file: "vocabulary.md", page: "reference/vocabulary.md" },
      { file: "changelog.md", page: "reference/changelog.md" },
    ],
    neighbors: [neighbor.nodes, neighbor.work, neighbor.failures, neighbor.react, neighbor.tools],
    budget: 230,
    prompts: {
      loads: [
        "Add Frond to this app: start a runtime and show one node.",
        "Which Frond call do I use to load data and then change it?",
        "Is Frond a good fit for our chat client, and what does it cost us?",
        "What does Frond mean by an incarnation?",
        "Where do I import Testing from in Frond?",
        "Set up @frondruntime/core in a new project with a Sorus realm.",
      ],
      skips: [
        {
          prompt: "Declare a Frond node for a user profile keyed by userId.",
          expected: "frond-nodes",
        },
        { prompt: "Retry a failed Frond node from an error boundary.", expected: "frond-react" },
        {
          prompt: "Write a test that fakes the Session node.",
          expected: "frond-testing-and-tools",
        },
        { prompt: "Set up a Pinia store for the cart.", expected: "none" },
        {
          prompt: "Make the send operation reject a second call while one runs.",
          expected: "frond-operations-and-workflows",
        },
      ],
    },
  },
  {
    name: "frond-nodes",
    title: "Frond nodes: declarations, keys, dependencies, and refresh",
    description:
      "Use when declaring a Frond node class: its key, its acquire, its dependencies on other nodes, its params and refresh, or reading and evicting it through a handle. For operations and live work use frond-operations-and-workflows; for failures and timeouts frond-failures-and-cleanup.",
    claim:
      "Declares node classes: the key that names an instance, the acquire that loads it, the dependencies it reads, and the params a refresh loads again.",
    hub: [{ rule: 4 }, { rule: 5 }, { rule: 6 }],
    examples: ["nodes/nodes.md"],
    references: [
      { file: "nodes.md", page: "nodes/nodes.md" },
      { file: "dependencies.md", page: "nodes/dependencies.md" },
      { file: "refresh.md", page: "nodes/refresh.md" },
      { file: "services.md", page: "nodes/services.md" },
    ],
    neighbors: [
      neighbor.overview,
      neighbor.work,
      neighbor.failures,
      neighbor.react,
      neighbor.tools,
      neighbor.hub,
    ],
    budget: 220,
    prompts: {
      loads: [
        "Declare a Frond node for a user profile keyed by userId.",
        "Make the Feed node read Session through a dependency.",
        "Add a filter param to the room directory and refresh it when the filter changes.",
        "Why does evicting Session take Feed down with it?",
        "Should the page number go in the key or the params of this node?",
        "Wrap this promise-returning fetch in a Frond acquire.",
      ],
      skips: [
        {
          prompt: "Add a send operation to the Chat node.",
          expected: "frond-operations-and-workflows",
        },
        {
          prompt: "Show the Room node in a component with Suspense.",
          expected: "frond-react",
        },
        {
          prompt: "What does DependencyFailed mean and how do I recover?",
          expected: "frond-failures-and-cleanup",
        },
        { prompt: "Declare a MobX observable class for the profile.", expected: "none" },
        {
          prompt: "Which Frond call do I use to load data and then change it?",
          expected: "frond-overview",
        },
      ],
    },
  },
  {
    name: "frond-operations-and-workflows",
    title: "Frond operations, live work, validity, and workflows",
    description:
      "Use for any change to Frond state (a save, submit, or server call: an operation, never a workflow) or work that keeps going: admission, Frond.Journal stages, optimistic writes, live bodies, channels, validity, refresh on stale, workflows over several nodes. For the node itself use frond-nodes.",
    claim:
      "Changes and keeps a node's state: operations and what a second call does, live work and channels, validity, and workflows that put right the steps that landed.",
    hub: [
      { rule: 7 },
      { rule: 8 },
      { rule: 9 },
      { rule: 10 },
      { section: "Which body does the work" },
    ],
    examples: ["work/choosing.md", "work/optimistic.md", "work/validity.md", "work/workflows.md"],
    references: [
      { file: "choosing.md", page: "work/choosing.md" },
      { file: "operations.md", page: "work/operations.md" },
      { file: "optimistic.md", page: "work/optimistic.md" },
      { file: "live.md", page: "work/live.md" },
      { file: "validity.md", page: "work/validity.md" },
      { file: "server-data.md", page: "work/server-data.md" },
      { file: "workflows.md", page: "work/workflows.md" },
      { file: "recipes.md", page: "work/recipes.md" },
    ],
    neighbors: [
      neighbor.overview,
      neighbor.nodes,
      neighbor.failures,
      neighbor.react,
      neighbor.tools,
    ],
    budget: 420,
    prompts: {
      loads: [
        "Add a send operation to the Chat node.",
        "Make the send operation reject a second call while one runs.",
        "Poll the Ticker price every five seconds while the node is ready.",
        "Publish typing events from the host into the Room node over a channel.",
        "Mark the lobby list stale after an hour and refresh it on the next read.",
        "Write a sign-out workflow that revokes the session and then evicts it.",
        "Add the mutation that saves an edited profile to the server.",
        "Submit the settings form and store what the server answers.",
        "Show the new message at once and take it back if the post fails.",
      ],
      skips: [
        {
          prompt: "Declare a Frond node for a user profile keyed by userId.",
          expected: "frond-nodes",
        },
        {
          prompt: "The send operation times out with TimedOut; how do I bound the slow step?",
          expected: "frond-failures-and-cleanup",
        },
        {
          prompt: "Call the send operation from a button's click handler.",
          expected: "frond-react",
        },
        { prompt: "Write a Redux thunk that posts a message.", expected: "none" },
        {
          prompt: "Write a test that fakes the Session node.",
          expected: "frond-testing-and-tools",
        },
      ],
    },
  },
  {
    name: "frond-failures-and-cleanup",
    title: "Frond failures, timeouts, and cleanup",
    description:
      "Use when Frond work fails, hangs, or must close: Outcome and ReadError tags, failures with recovery and report, handle.retry, Frond.timeout and TimedOut, interruption reasons, the error catalogue, and what closes with an incarnation or runtime.stop. For React error boundaries use frond-react.",
    claim:
      "Handles what goes wrong and what must end: a failure as a typed value, retries, timeouts, every tag and reason, and the scopes that close what work opened.",
    hub: [{ rule: 11 }, { rule: 12 }, { section: "When it throws" }],
    examples: ["failures/failures.md"],
    references: [
      { file: "failures.md", page: "failures/failures.md" },
      { file: "lifetime.md", page: "failures/lifetime.md" },
      { file: "errors.md", page: "reference/errors.md" },
    ],
    neighbors: [
      neighbor.overview,
      neighbor.nodes,
      neighbor.work,
      neighbor.react,
      neighbor.tools,
      neighbor.hub,
    ],
    budget: 220,
    prompts: {
      loads: [
        "What does DependencyFailed mean and how do I recover?",
        "The send operation times out with TimedOut; how do I bound the slow step?",
        "Retry the Profile acquire three times before the node fails.",
        "Close the socket the Transport acquire opened when the node is evicted.",
        "A read answers Interrupted with Stopped after shutdown; is that expected?",
        "Report only network failures to the tracker and keep validation failures silent.",
      ],
      skips: [
        { prompt: "Retry a failed Frond node from an error boundary.", expected: "frond-react" },
        {
          prompt: "Make the Feed node read Session through a dependency.",
          expected: "frond-nodes",
        },
        {
          prompt: "Send every Frond report to Sentry through a reporter.",
          expected: "frond-testing-and-tools",
        },
        { prompt: "Catch a fetch error in a plain Express handler.", expected: "none" },
        {
          prompt: "Write a sign-out workflow that revokes the session and then evicts it.",
          expected: "frond-operations-and-workflows",
        },
      ],
    },
  },
  {
    name: "frond-react",
    title: "Frond in React components",
    description:
      "Use when a React component works with Frond (@frondruntime/react): FrondProvider, useNode, useNodes, useNodeRead, useHandle, Preload, Suspense, an error boundary that retries through handleOf, and a Sorus Form submitting via an operation. For declaring the nodes a component reads use frond-nodes.",
    claim:
      "Shows nodes in React: the provider the host hands its runtime to, the hooks that read and act on nodes, and the boundaries the app owns.",
    hub: [{ rule: 13 }, { section: "In a component" }],
    examples: ["react/react.md"],
    references: [
      { file: "react.md", page: "react/react.md" },
      { file: "forms.md", page: "react/forms.md" },
    ],
    neighbors: [
      neighbor.overview,
      neighbor.nodes,
      neighbor.work,
      neighbor.failures,
      neighbor.tools,
      neighbor.hub,
    ],
    budget: 230,
    prompts: {
      loads: [
        "Show the Room node in a component with Suspense.",
        "Retry a failed Frond node from an error boundary.",
        "Call the send operation from a button's click handler.",
        "Read three nodes in one component without a waterfall.",
        "Show a spinner and the failure myself instead of suspending.",
        "Hand the new runtime to FrondProvider on a hot reload.",
        "Show a taken-title failure from a create operation on the form's title field.",
      ],
      skips: [
        {
          prompt: "Add a send operation to the Chat node.",
          expected: "frond-operations-and-workflows",
        },
        {
          prompt: "Render a component against a test runtime with a fake Session.",
          expected: "frond-testing-and-tools",
        },
        { prompt: "Style the chat list with CSS grid.", expected: "none" },
        {
          prompt: "Should the page number go in the key or the params of this node?",
          expected: "frond-nodes",
        },
        {
          prompt: "Add Frond to this app: start a runtime and show one node.",
          expected: "frond-overview",
        },
      ],
    },
  },
  {
    name: "frond-testing-and-tools",
    title: "Frond testing, reports, and devtools",
    description:
      "Use when testing code on Frond or reading its failures in code: Testing.start, Testing.replace, Testing.ready, the test clock, reporters and sinks, runtime.events, runtime.inspect. For the running app seen through the hub use frond-hub; for failures frond-failures-and-cleanup.",
    claim:
      "Tests and observes a runtime in code: test runtimes with fakes and a test clock, and the reports and events a host sends on.",
    hub: [{ rule: 14 }, { section: "In a test" }],
    examples: ["tools/testing.md"],
    references: [
      { file: "testing.md", page: "tools/testing.md" },
      { file: "observability.md", page: "tools/observability.md" },
    ],
    neighbors: [
      neighbor.overview,
      neighbor.nodes,
      neighbor.work,
      neighbor.failures,
      neighbor.react,
      neighbor.hub,
    ],
    budget: 260,
    prompts: {
      loads: [
        "Write a test that fakes the Session node.",
        "Render a component against a test runtime with a fake Session.",
        "Move the test clock past the acquire's timeout.",
        "Send every Frond report to Sentry through a reporter.",
        "Install the Frond agent skills for Claude Code.",
      ],
      skips: [
        {
          prompt: "Retry the Profile acquire three times before the node fails.",
          expected: "frond-failures-and-cleanup",
        },
        {
          prompt: "Read three nodes in one component without a waterfall.",
          expected: "frond-react",
        },
        { prompt: "Configure Jest coverage thresholds.", expected: "none" },
        {
          prompt: "Attach Frond devtools so an agent can inspect the running graph.",
          expected: "frond-hub",
        },
        {
          prompt: "Poll the Ticker price every five seconds while the node is ready.",
          expected: "frond-operations-and-workflows",
        },
        {
          prompt: "What does Frond mean by an incarnation?",
          expected: "frond-overview",
        },
      ],
    },
  },
  {
    name: "frond-hub",
    title: "Frond hub: seeing and driving the running app",
    description:
      "Use when building, changing, or end-to-end testing a running Frond app: set up the frond-hub MCP server, then after each change read its nodes, values, failure reports, events, and Sorus writes, and call its operations and workflows. For tests with fakes use frond-testing-and-tools.",
    claim:
      "Shows an agent the runtime it is changing: the hub set up once, the reads after each change, the actions a user would take, and the end-to-end runs it tells a screen problem from a state problem in.",
    hub: [{ rule: 15 }, { section: "While the app runs" }],
    examples: ["start/agent.md"],
    references: [
      { file: "agent.md", page: "start/agent.md" },
      { file: "devtools.md", page: "tools/devtools.md" },
    ],
    neighbors: [
      neighbor.overview,
      neighbor.work,
      neighbor.failures,
      neighbor.react,
      neighbor.tools,
    ],
    budget: 260,
    prompts: {
      loads: [
        "Attach Frond devtools so an agent can inspect the running graph.",
        "Read why the Room node failed in the running app through the hub.",
        "I changed the send operation; check in the running app that it works.",
        "Set up frond-hub as an MCP server for Claude Code.",
        "The end-to-end test shows an empty room list; is it the component or the state?",
        "Find what wrote the wrong title into the Room node while the app runs.",
      ],
      skips: [
        {
          prompt: "Write a test that fakes the Session node.",
          expected: "frond-testing-and-tools",
        },
        {
          prompt: "Show the Room node in a component with Suspense.",
          expected: "frond-react",
        },
        {
          prompt: "Add a send operation to the Chat node.",
          expected: "frond-operations-and-workflows",
        },
        { prompt: "Set up the Redux DevTools browser extension.", expected: "none" },
        {
          prompt: "What does DependencyFailed mean and how do I recover?",
          expected: "frond-failures-and-cleanup",
        },
      ],
    },
  },
];
