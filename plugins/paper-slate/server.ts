// bb-plugin-paper-slate backend. The plugin only contributes a theme; bb still
// needs a server entry, so this one just records that it loaded.
export default function paperSlate(bb: { log: { info(message: string): void } }) {
  bb.log.info("Paper and Slate loaded");
}
