// bb-plugin-glass backend. The plugin only contributes a theme; bb still
// needs a server entry, so this one just records that it loaded.
export default function glass(bb: { log: { info(message: string): void } }) {
  bb.log.info("Glass loaded");
}
