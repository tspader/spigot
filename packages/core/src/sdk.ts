// What a provider is written against. A provider fills in Provider.Provider:
// it reads its source through the Http.Client it is handed, says what it
// found as Store rows and facts, and keeps what it needs for itself in its
// own file with Keep and State. Nothing else of spigot is its business.
export { Fail } from "./fail";
export { Html } from "./html";
export { Http } from "./http";
export { Keep } from "./keep";
export { Provider } from "./provider";
export { State } from "./state";
export type { Store } from "./store";
