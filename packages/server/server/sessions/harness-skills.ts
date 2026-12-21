/**
 * harness-skills.ts — which skills the assistant in a session can be asked to run, and how.
 *
 * A `Record<HarnessId, SkillSource | null>`, shaped like `rename-spec.ts` and `modelSwitch.ts`:
 * adding a harness breaks the build here rather than silently shipping a control that does
 * nothing, and every `null` is a FINDING with its own sentence rather than an omission.
 *
 * Sources and invocation forms are declared per harness in skill-source.ts. Protocol-advertised
 * commands arrive separately through structured chat state; this reader only lists installed files.
 *
 * PATHS COME FROM `HOME_DIR`, never `CLAUDE_DIR`. The two differ exactly where it matters: a
 * container can mount somebody else's `~/.claude` read-only, and reading skills out of it would
 * offer the operator's skills to a session that cannot run them. Same distinction `cli-hooks.ts`
 * and `mcp-list.ts` make.
 *
 * MEASURED on this machine against claude 2.1.260, because the plugin layout is not the one a
 * flat walk would find:
 *   ~/.claude/skills/<name>/SKILL.md                                       → `/<name>`
 *   ~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/skills/<name>/SKILL.md
 *                                                                          → `/<plugin>:<name>`
 *   <cwd>/.claude/skills/<name>/SKILL.md                                   → `/<name>`
 * The plugin prefix is the PLUGIN segment, not the marketplace — `superpowers-dev/superpowers/
 * 6.0.2/skills/brainstorming` is invoked as `/superpowers:brainstorming`, and
 * `blpsoares/claude-code-notifications/1.7.0` as `claude-code-notifications:…`. Walking the cache
 * root as though it held skill directories (which is what a single flat `userDirs` entry would do)
 * finds nothing at all: its first level is marketplaces.
 *
 * The list is a CONVENIENCE for typing, never an authority: what the session accepts is whatever
 * its own CLI resolves — a plugin can be installed and disabled, and nothing on disk says so — and
 * this only helps somebody type it.
 */

import { join } from 'node:path'
import type { HarnessId } from '@agentistics/core'
import { HARNESS_SKILLS, type HarnessSkill, parseSkillFrontmatter, skillLine } from './skill-source'
import { HOME_DIR, HERMES_DIR } from '../config'

// The PURE half lives in `skill-source.ts` and is re-exported, so every existing importer of this
// module is untouched. See that file's header for why the split exists.
export * from './skill-source'

export async function readHarnessSkills(harness: string, cwd: string, roots: { home?: string; hermes?: string; opencodeConfig?: string } = {}): Promise<HarnessSkill[]> {
  const spec = HARNESS_SKILLS[harness as HarnessId]
  if (!spec) return []
  const { readdir, readFile } = await import('node:fs/promises')
  const found = new Map<string, HarnessSkill>()

  const dirs = async (root: string): Promise<string[]> => {
    try { return await readdir(root) } catch { return [] }
  }

  /** One directory of skill directories. `prefix` is a plugin's, empty for user and project. */
  const walk = async (root: string, scope: HarnessSkill['scope'], prefix: string, depth = 0) => {
    const notSkills = new Set<string>()
    for (const entry of await dirs(root)) {
      try {
        const text = await readFile(join(root, entry, 'SKILL.md'), 'utf8')
        const fm = parseSkillFrontmatter(text)
        const name = `${prefix}${fm.name ?? entry}`
        // First writer wins: a project skill and a user skill of the same name are one command, and
        // listing it twice would offer a choice the CLI does not have.
        if (!found.has(name)) {
          found.set(name, {
            name, description: fm.description ?? '', scope, path: join(root, entry, 'SKILL.md'),
            ...(harness === 'opencode' ? { line: skillLine(harness, name)! } : {}),
          })
        }
      } catch { notSkills.add(entry) /* not a skill directory, or unreadable */ }
    }
    // Hermes groups installed skills in category directories (category/skill, at most 3 levels).
    // Never enter a directory that is itself a skill (its references/ and scripts/ are not skills),
    // and descend only real directories so a symlink to an ancestor cannot recurse forever.
    if (harness === 'hermes' && depth < 2) {
      try {
        for (const entry of await readdir(root, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && notSkills.has(entry.name)) await walk(join(root, entry.name), scope, prefix, depth + 1)
        }
      } catch { /* missing or unreadable root */ }
    }
  }

  const home = roots.home ?? HOME_DIR
  for (const d of spec.userDirs) {
    const root = harness === 'hermes' ? join(roots.hermes ?? (roots.home ? join(home, '.hermes') : HERMES_DIR), 'skills')
      : d.startsWith('.config/opencode/') ? join(roots.opencodeConfig ?? join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'opencode'), d.slice('.config/opencode/'.length))
      : join(home, d)
    await walk(root, 'user', '')
  }
  for (const r of spec.pluginRoots) {
    const root = join(home, r)
    for (const marketplace of await dirs(root)) {
      for (const plugin of await dirs(join(root, marketplace))) {
        for (const version of await dirs(join(root, marketplace, plugin))) {
          await walk(join(root, marketplace, plugin, version, 'skills'), 'plugin', `${plugin}:`)
        }
      }
    }
  }
  for (const d of spec.projectDirs) await walk(join(cwd, d), 'project', '')

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}
