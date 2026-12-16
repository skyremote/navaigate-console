import { homedir, tmpdir } from "node:os"
import { z } from "zod"
import defaults from "../profile/community.defaults.json" with { type: "json" }

const location = z.string().min(1).nullable()
const profile = z.strictObject({ codexHome: location, configHome: location })

// Use the host's own Codex profile. A normal installation leaves both
// locations unset and lets the CLI discover the signed-in account. Never
// accept an account directory from a chat, a client RPC or the project.
export function childEnvironment(env: NodeJS.ProcessEnv) {
  const paths = profile.parse({
    codexHome: env.CODEX_HOME || defaults.codexHome,
    configHome: env.XDG_CONFIG_HOME || defaults.configHome,
  })
  const clean: NodeJS.ProcessEnv = { HOME: homedir(), TMPDIR: tmpdir() }
  if (paths.codexHome) clean.CODEX_HOME = paths.codexHome
  if (paths.configHome) clean.XDG_CONFIG_HOME = paths.configHome
  for (const key of ["PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "SystemRoot", "PATHEXT", "LOCALAPPDATA"]) {
    if (env[key]) clean[key] = env[key]
  }
  return clean
}
