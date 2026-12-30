import { pathToFileURL } from "node:url";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { adminApp } from "../lib/auth/firebase";
import { createEmailRenderer } from "../lib/email/render";
import {
  loadEmailTemplates,
  loadEmailTemplateSamples,
  templateBaseName,
  type MailTemplate,
  type MailTemplateDocument,
} from "../lib/email/templates";

// Copy the email templates of this repo (`email-templates/`) into the Firestore
// `mail_templates` collection read by Trigger Email (#227, ADR 0011 §3). Runs from the
// deploy job when EMAIL_EXTENSION is `on`, with the deployer's credentials (ADC):
//
//   pnpm --filter @workspace/api-server exec tsx src/cli/sync-email-templates.ts [--dry-run]
//
// Creates or updates each template by document id = template name and **never deletes**
// one: queued mail may still reference a template the repo no longer has. Idempotent: an
// unchanged document is not written. Before writing, every template is rendered with its
// sample data, so a syntax error or a missing partial fails here and not at send time.
// Prints template names and counts only (no template data, no addresses).

export const TEMPLATES_COLLECTION = "mail_templates";
/** Every field Trigger Email reads from a template; one this repo doesn't set must be absent. */
const EXTENSION_FIELDS = ["subject", "html", "text", "amp", "attachments", "partial"] as const;

/** The store the sync writes to. Deliberately has no delete. */
export interface TemplateStore {
  /** The current documents for these ids; a missing document is absent from the map. */
  read(names: readonly string[]): Promise<Map<string, Record<string, unknown>>>;
  /** Create or replace one document. */
  write(name: string, doc: MailTemplateDocument): Promise<void>;
}

export type SyncResult = { created: string[]; updated: string[]; unchanged: string[]; dryRun: boolean };

function toDocument(t: MailTemplate): MailTemplateDocument {
  const doc: MailTemplateDocument = {};
  if (t.subject !== undefined) doc.subject = t.subject;
  if (t.html !== undefined) doc.html = t.html;
  if (t.text !== undefined) doc.text = t.text;
  if (t.partial) doc.partial = true;
  return doc;
}

function sameContent(current: Record<string, unknown>, desired: MailTemplateDocument): boolean {
  const want = desired as Record<string, unknown>;
  return EXTENSION_FIELDS.every((f) => current[f] === want[f] || (f === "partial" && !current[f] && !want[f]));
}

/** Renders every template with its sample data; throws on the first failure. */
export async function checkTemplates(templates: readonly MailTemplate[], dir?: string): Promise<void> {
  const samples = await loadEmailTemplateSamples(dir);
  const renderer = createEmailRenderer(templates);
  for (const name of renderer.names) {
    const sample = samples.get(templateBaseName(name));
    if (!sample) throw new Error(`${name}: no sample.json for ${templateBaseName(name)}`);
    renderer.render(name, sample);
  }
}

export async function syncEmailTemplates(
  store: TemplateStore,
  templates: readonly MailTemplate[],
  opts: { dryRun?: boolean } = {},
): Promise<SyncResult> {
  const result: SyncResult = { created: [], updated: [], unchanged: [], dryRun: opts.dryRun ?? false };
  const current = await store.read(templates.map((t) => t.name));
  for (const t of templates) {
    const desired = toDocument(t);
    const existing = current.get(t.name);
    if (existing && sameContent(existing, desired)) {
      result.unchanged.push(t.name);
      continue;
    }
    if (!result.dryRun) await store.write(t.name, desired);
    (existing ? result.updated : result.created).push(t.name);
  }
  return result;
}

let firestore: Firestore | undefined;

/** `mail_templates` in the `(default)` database (ADR 0011 §4). The client is created on first use. */
export function firestoreTemplateStore(): TemplateStore {
  const collection = () => {
    firestore ??= getFirestore(adminApp());
    return firestore.collection(TEMPLATES_COLLECTION);
  };
  return {
    async read(names) {
      const out = new Map<string, Record<string, unknown>>();
      if (names.length === 0) return out;
      const col = collection();
      const snaps = await col.firestore.getAll(...names.map((n) => col.doc(n)));
      for (const snap of snaps) if (snap.exists) out.set(snap.id, snap.data() ?? {});
      return out;
    },
    async write(name, doc) {
      // set() without merge: the document becomes exactly the repo's version.
      await collection().doc(name).set(doc);
    },
  };
}

// gRPC status PERMISSION_DENIED.
const PERMISSION_DENIED = 7;

async function main(argv: string[]): Promise<number> {
  const dryRun = argv.includes("--dry-run");
  const templates = await loadEmailTemplates();
  await checkTemplates(templates);
  try {
    const r = await syncEmailTemplates(firestoreTemplateStore(), templates, { dryRun });
    const verb = dryRun ? "would be " : "";
    const list = (names: string[]) => (names.length ? ` (${names.join(", ")})` : "");
    console.log(`${TEMPLATES_COLLECTION}: ${r.created.length} ${verb}created${list(r.created)}`);
    console.log(`${TEMPLATES_COLLECTION}: ${r.updated.length} ${verb}updated${list(r.updated)}`);
    console.log(`${TEMPLATES_COLLECTION}: ${r.unchanged.length} unchanged. Nothing is ever deleted.`);
    return 0;
  } catch (err) {
    if ((err as { code?: unknown })?.code === PERMISSION_DENIED) {
      console.error(
        `::error::Permission denied on Firestore ${TEMPLATES_COLLECTION}. The deployer needs a Firestore data role ` +
          "(roles/datastore.user), granted by infra/bootstrap.sh (docs/firebase-deployment.md §4).",
      );
      return 1;
    }
    // The code or name only: a Firestore message may quote document content.
    console.error(`::error::Template sync failed: ${String((err as { code?: unknown })?.code ?? (err as Error)?.name)}`);
    return 1;
  } finally {
    await firestore?.terminate();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
