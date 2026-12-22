// Registers a DOM for the React tests only: core's tests run without one.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// React detects browser timing support when its renderer loads.
console.timeStamp ??= () => {};
