declare module "*.json?lingui" {
  import type { Messages } from "@lingui/core";
  const messages: Messages;
  export default messages;
}

/** One namespace of a catalog (`?lingui=t`, #162). */
declare module "*.json?lingui=t" {
  import type { Messages } from "@lingui/core";
  const messages: Messages;
  export default messages;
}

/** The unsubscribe page's namespace (`?lingui=u`, #229). */
declare module "*.json?lingui=u" {
  import type { Messages } from "@lingui/core";
  const messages: Messages;
  export default messages;
}
