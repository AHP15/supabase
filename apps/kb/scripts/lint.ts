import { convertToTSX } from '@astrojs/compiler'
import { spawnSync } from 'node:child_process'
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { SourceMap } from 'node:module'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  options: { format: { type: 'string', default: 'unix' } },
  allowPositionals: true,
})
const paths = positionals.length ? positionals : ['.']
const astroFiles = new Set(
  paths.flatMap((path) => {
    if (!statSync(path).isDirectory()) return path.endsWith('.astro') ? [path] : []
    return globSync('**/*.astro', { cwd: path, exclude: ['node_modules', 'dist', '.astro'] }).map(
      (file) => join(path, file)
    )
  })
)

// Oxlint only sees Astro scripts. Pass the templates through the same shadcn rules as JSX.
// Explicit paths let concurrent lint and ratchet runs ignore each other's generated files.
mkdirSync('.cache', { recursive: true })
const dir = mkdtempSync('.cache/oxlint-')
const templates = new Map<string, { filename: string; sourceMap: SourceMap }>()
try {
  for (const filename of astroFiles) {
    const { code, map, diagnostics } = await convertToTSX(readFileSync(filename, 'utf8'), {
      filename,
      sourcemap: 'external',
    })
    const error = diagnostics.find((diagnostic) => diagnostic.severity === 1)
    if (error) throw new Error(`${filename}: ${error.text}`)

    const target = `${dir}/${templates.size}.tsx`
    writeFileSync(target, code)
    templates.set(target, { filename, sourceMap: new SourceMap({ sourceRoot: '', ...map }) })
  }

  const result = spawnSync('oxlint', [...paths, ...templates.keys(), '--format', values.format], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (result.error) throw result.error
  let output = result.stdout
  if (values.format === 'json') {
    // The ratchet only reads rule IDs and filenames.
    for (const [target, { filename }] of templates) {
      output = output.replaceAll(JSON.stringify(target), JSON.stringify(filename))
    }
  } else {
    output = output.replace(/^(.+?):(\d+):(\d+):/gm, (location, file, line, column) => {
      const template = templates.get(file)
      if (!template) return location
      const origin = template.sourceMap.findOrigin(Number(line), Number(column))
      if (!('lineNumber' in origin)) return template.filename + ':'
      return `${template.filename}:${origin.lineNumber}:${origin.columnNumber}:`
    })
  }
  process.stdout.write(output)
  process.exitCode = result.status ?? 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
