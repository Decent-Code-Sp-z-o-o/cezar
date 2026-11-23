import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ApiRun, HealthResponse, WorktreeEntry } from '@open-mercato/cezar-api-client'

import { TaskFilesRoute } from './task-files'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// ---- fixtures --------------------------------------------------------------------------------

const RUN: ApiRun = {
  id: 'r1',
  title: 'do the thing plz',
  titleSummary: 'Do the thing',
  workflow: 'quick-task',
  task: 'Summarize what this project does.',
  status: 'review',
  createdAt: '2026-07-15T08:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  worktreePath: '/tmp/wt/r1',
  branch: 'cez/abc12345',
  baseBranch: 'main',
  steps: [
    { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
  ],
}

const HEALTH: HealthResponse = {
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/demo.git' },
  checks: [],
  defaultRunner: 'claude',
  forge: { kind: 'github', available: true },
  capabilities: { localHandoff: true, terminal: false, webTerminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
}

/** The worktree the stub serves: a root with one lazy directory and every preview kind. */
const ROOT: WorktreeEntry = {
  type: 'dir',
  path: '',
  entries: [
    { name: 'src', type: 'dir' },
    { name: 'big.txt', type: 'file', size: 900_000 },
    { name: 'blob.dat', type: 'file', size: 4096 },
    { name: 'hello.ts', type: 'file', size: 27 },
    { name: 'logo.png', type: 'file', size: 2048 },
    { name: 'report.pdf', type: 'file', size: 4096 },
    { name: 'page.html', type: 'file', size: 512 },
  ],
}

const FILES: Record<string, WorktreeEntry> = {
  src: { type: 'dir', path: 'src', entries: [{ name: 'nested.md', type: 'file', size: 8 }] },
  'src%2Fnested.md': { type: 'file', path: 'src/nested.md', size: 8, binary: false, tooLarge: false, content: '# hello\n\nworld' },
  'hello.ts': { type: 'file', path: 'hello.ts', size: 27, binary: false, tooLarge: false, content: "export const hi = 'world'\n" },
  // The preview kinds come from the server's `preview` field — the client never re-derives them.
  'logo.png': { type: 'file', path: 'logo.png', size: 2048, binary: true, tooLarge: false, preview: 'image' },
  'report.pdf': { type: 'file', path: 'report.pdf', size: 4096, binary: true, tooLarge: false, preview: 'pdf' },
  'page.html': { type: 'file', path: 'page.html', size: 512, binary: false, tooLarge: false, content: '<p>hi</p>', preview: 'html' },
  'big.txt': { type: 'file', path: 'big.txt', size: 900_000, binary: false, tooLarge: true },
  'blob.dat': { type: 'file', path: 'blob.dat', size: 4096, binary: true, tooLarge: false },
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Fetch stub in the house style (task-changes.test.tsx): records requests, serves the run,
 *  health and worktree fixtures, and lets a test override specific `METHOD path` keys. */
function stubFetch(overrides: Record<string, () => Response> = {}): string[] {
  const sent: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      const method = init.method ?? 'GET'
      sent.push(`${method} ${path}`)
      const override = overrides[`${method} ${path}`]
      if (override) return override()
      if (method === 'GET' && path === '/api/v1/runs/r1') return jsonResponse(RUN)
      if (method === 'GET' && path === '/api/v1/health') return jsonResponse(HEALTH)
      if (method === 'GET' && path === '/api/v1/runs/r1/files?path=') return jsonResponse(ROOT)
      const filesMatch = /^\/api\/v1\/runs\/r1\/files\?path=(.+)$/.exec(path)
      if (method === 'GET' && filesMatch && FILES[filesMatch[1]!]) return jsonResponse(FILES[filesMatch[1]!])
      return jsonResponse({ error: `unstubbed: ${path}` }, 404)
    }),
  )
  return sent
}

function renderFilesRoute() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={['/tasks/r1/files']}>
        <Routes>
          <Route path="/tasks/:id/files" element={<TaskFilesRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const treeButton = (slot: string, path: string) =>
  document.querySelector(`[data-slot="${slot}"][data-path="${path}"]`) as HTMLButtonElement | null

async function openFile(path: string) {
  await waitFor(() => expect(treeButton('files-file', path)).not.toBeNull())
  fireEvent.click(treeButton('files-file', path)!)
}

// ---- the route -------------------------------------------------------------------------------

describe('the Files tab route', () => {
  it('renders the header with Files active, the root listing, and the select-a-file prompt', async () => {
    stubFetch()
    renderFilesRoute()

    await waitFor(() => expect(document.querySelector('[data-slot="files-tree"]')).not.toBeNull())
    expect(
      document.querySelector('[data-slot="run-tabs"] a[aria-current="page"]')?.textContent,
    ).toBe('Files')
    // Dirs first (the server's order, rendered verbatim), then files.
    const rows = [...document.querySelectorAll('[data-slot="files-dir"], [data-slot="files-file"]')].map(
      (el) => (el as HTMLElement).dataset.path,
    )
    // The redesign groups the tree: dirs, then plain files by name, then junk last (the
    // binary/logo/media group). The fork's pdf/html preview fixtures ride the same ordering.
    expect(rows).toEqual(['src', 'big.txt', 'blob.dat', 'hello.ts', 'page.html', 'logo.png', 'report.pdf'])
    // The image is listed, after the source files and in the tertiary ink (redesign 2026-11).
    const logo = document.querySelector<HTMLElement>('[data-slot="files-file"][data-path="logo.png"]')!
    expect(logo.dataset.junk).toBe('true')
    expect(logo.className).toContain('text-soft-foreground')
    expect(document.querySelector<HTMLElement>('[data-slot="files-file"][data-path="hello.ts"]')!.dataset.junk).toBeUndefined()
    // Nothing selected yet — the pane says so instead of pretending.
    expect(screen.getByRole('heading', { level: 2, name: 'Select a file' })).toBeTruthy()
    // Desktop only: the tree owns its scroller so a deep tree never drags the preview along.
    // Below md the columns stack and the page IS the pane, so none of it applies there.
    await waitFor(() => expect(document.querySelector('[data-slot="files-tree-pane"]')).not.toBeNull())
    const pane = document.querySelector('[data-slot="files-tree-pane"]') as HTMLElement
    // Sized by the split layout, not from the header: no sticky pin, no viewport arithmetic.
    expect(document.querySelector('[data-route="task-files"]')?.className).toContain('md:h-full')
    expect(pane.className).not.toContain('sticky')
    expect(pane.className).not.toContain('calc(')
    expect(pane.className).toContain('md:overflow-y-auto')
    expect(pane.className).toContain('md:overscroll-contain')
    expect(pane.className.split(' ')).not.toContain('overflow-y-auto')
    // A splitter beside the tree widens it from md up (hidden on phones, where it is full-width).
    const splitter = pane.nextElementSibling as HTMLElement
    expect(splitter.dataset.slot).toBe('tree-pane-resize')
    expect(splitter.className).toContain('hidden md:block')
    fireEvent.keyDown(splitter.querySelector('[role="separator"]')!, { key: 'End' })
    expect(pane.style.getPropertyValue('--tree-pane-width')).not.toBe('')
    expect(pane.className).toContain('md:w-(--tree-pane-width)!')
    // The preview scrolls on its own too, and a text preview holds nothing focusable: without a
    // tab stop WebKit (the desktop app) leaves a keyboard user no way to scroll a long file.
    const preview = document.querySelector('[data-slot="file-preview-pane"]') as HTMLElement
    expect(preview.className).toContain('md:overflow-y-auto')
    expect(preview.tabIndex).toBe(0)
    expect(preview.getAttribute('role')).toBe('region')
    expect(preview.getAttribute('aria-label')).toBe('File preview')
  })

  it('directories are lazy: closed by default, fetched only on first expand', async () => {
    const sent = stubFetch()
    renderFilesRoute()
    await waitFor(() => expect(treeButton('files-dir', 'src')).not.toBeNull())

    // Closed, and its listing was NOT fetched.
    expect(treeButton('files-dir', 'src')?.dataset.state).toBe('closed')
    expect(sent.some((r) => r.includes('path=src'))).toBe(false)

    fireEvent.click(treeButton('files-dir', 'src')!)
    await waitFor(() => expect(treeButton('files-file', 'src/nested.md')).not.toBeNull())
    expect(sent.some((r) => r === 'GET /api/v1/runs/r1/files?path=src')).toBe(true)
    expect(treeButton('files-dir', 'src')?.dataset.state).toBe('open')

    // Collapsing folds the rows again.
    fireEvent.click(treeButton('files-dir', 'src')!)
    expect(treeButton('files-file', 'src/nested.md')).toBeNull()
  })

  it('a text file previews with line numbers and Shiki tokens by extension', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('hello.ts')

    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-code"]')).not.toBeNull())
    const code = document.querySelector('[data-slot="file-preview-code"]') as HTMLElement
    expect(code.dataset.lang).toBe('typescript')
    expect(code.textContent).toContain("export const hi = 'world'")
    // The header names the file and its honest size.
    expect(document.querySelector('[data-slot="file-preview-head"]')?.textContent).toContain('hello.ts')
    expect(document.querySelector('[data-slot="file-preview-head"]')?.textContent).toContain('27 B')
    // The singleton's tokens land: at least one span carries a --syn-* color.
    await waitFor(
      () => {
        const colored = [...code.querySelectorAll('span[style]')].some((el) =>
          (el.getAttribute('style') ?? '').includes('var(--syn'),
        )
        expect(colored).toBe(true)
      },
      { timeout: 5000 },
    )
  })

  // The same grammar as the Changes tab's diff: scrolling a long file keeps its name pinned at the
  // top of the preview column. jsdom lays nothing out, so these are the conditions sticky needs:
  // the header is sticky and opaque, the card does not become a scroll container of its own
  // (`overflow-hidden` would pin the header to the card), and the column carries no top padding
  // that would park the stuck header below its edge.
  it('pins the preview header to the top of the column while the file scrolls', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('hello.ts')

    const head = (await waitFor(() => {
      const el = document.querySelector('[data-slot="file-preview-head"]')
      expect(el).not.toBeNull()
      return el
    })) as HTMLElement
    expect(head.className).toContain('sticky top-0')
    expect(head.className).toContain('bg-[color-mix(in_oklab,var(--muted)_40%,var(--card))]')
    expect(head.className).not.toContain('bg-muted/40')
    const card = document.querySelector('[data-slot="file-preview"]') as HTMLElement
    expect(card.className).toContain('overflow-clip')
    expect(card.className).not.toContain('overflow-hidden')
    const column = document.querySelector('[data-slot="file-preview-pane"]') as HTMLElement
    expect(column.className).not.toMatch(/(^|\s)(md:)?py-/)
  })

  it('an image renders inline through the raw URL (binary flag notwithstanding)', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('logo.png')

    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-image"]')).not.toBeNull())
    const img = document.querySelector('[data-slot="file-preview-image"]') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('/api/v1/runs/r1/files?path=logo.png&raw=1')
    expect(img.getAttribute('alt')).toBe('logo.png')
  })

  it('a size-capped file gets the honest too-large state, never a fake preview', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('big.txt')

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Too large to preview' })).toBeTruthy(),
    )
    expect(document.querySelector('[data-slot="file-preview"]')?.textContent).toContain('878.9 kB')
  })

  it('a binary non-image gets the binary state', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('blob.dat')

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Binary file' })).toBeTruthy(),
    )
  })

  it('a markdown file renders as formatted text with a Rendered | Source toggle', async () => {
    stubFetch()
    renderFilesRoute()
    // The src directory is lazy — its rows exist only once it is expanded.
    await waitFor(() => expect(treeButton('files-dir', 'src')).not.toBeNull())
    fireEvent.click(treeButton('files-dir', 'src')!)
    await openFile('src/nested.md')

    // Rendered by default (spec 2026-10-05-repo-file-browser Q8): the heading is real markup.
    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-markdown"]')).not.toBeNull())
    const rendered = document.querySelector('[data-slot="file-preview-markdown"]') as HTMLElement
    expect(rendered.querySelector('h1')?.textContent).toBe('hello')

    // Source flips to the Shiki code path and back.
    const source = document.querySelector('[data-slot="file-preview-view-toggle"] [data-view="source"]') as HTMLButtonElement
    expect(source.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(source)
    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-code"]')).not.toBeNull())
    expect((document.querySelector('[data-slot="file-preview-code"]') as HTMLElement).textContent).toContain('# hello')
    const renderedButton = document.querySelector('[data-slot="file-preview-view-toggle"] [data-view="rendered"]') as HTMLButtonElement
    fireEvent.click(renderedButton)
    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-markdown"]')).not.toBeNull())
  })

  it('a pdf renders in the browser viewer through the raw URL, with an open-raw link', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('report.pdf')

    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-pdf"]')).not.toBeNull())
    const frame = document.querySelector('[data-slot="file-preview-pdf"]') as HTMLIFrameElement
    expect(frame.getAttribute('src')).toBe('/api/v1/runs/r1/files?path=report.pdf&raw=1')
    expect(frame.getAttribute('title')).toBe('report.pdf')
    const openRaw = document.querySelector('[data-slot="file-preview-open-raw"]') as HTMLAnchorElement
    expect(openRaw.getAttribute('href')).toBe('/api/v1/runs/r1/files?path=report.pdf&raw=1')
    expect(openRaw.getAttribute('rel')).toBe('noreferrer')
  })

  it('an html file previews as a static document — the iframe is fully sandboxed', async () => {
    stubFetch()
    renderFilesRoute()
    await openFile('page.html')

    await waitFor(() => expect(document.querySelector('[data-slot="file-preview-html"]')).not.toBeNull())
    const frame = document.querySelector('[data-slot="file-preview-html"]') as HTMLIFrameElement
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('src')).toBe('/api/v1/runs/r1/files?path=page.html&raw=1')
  })

  it('a per-file 409 shows the server words as a refusal, not an outage', async () => {
    stubFetch({
      'GET /api/v1/runs/r1/files?path=hello.ts': () =>
        jsonResponse({ error: 'symlinks are not served: hello.ts' }, 409),
    })
    renderFilesRoute()
    await openFile('hello.ts')

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Cannot preview this file' })).toBeTruthy(),
    )
    expect(document.querySelector('[data-slot="file-preview"]')?.textContent).toContain('symlinks are not served')
  })

  it('a root 409 ("no worktree") replaces the whole browser with the server reason', async () => {
    stubFetch({
      'GET /api/v1/runs/r1/files?path=': () =>
        jsonResponse({ error: 'no worktree — this task ran directly in the repo working tree' }, 409),
    })
    renderFilesRoute()

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'No files to browse' })).toBeTruthy(),
    )
    expect(document.body.textContent).toContain('no worktree')
    expect(document.querySelector('[data-slot="files-tree"]')).toBeNull()
  })

  it('a non-409 root failure is a danger state', async () => {
    stubFetch({
      'GET /api/v1/runs/r1/files?path=': () => jsonResponse({ error: 'boom' }, 500),
    })
    renderFilesRoute()

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Could not load the files' })).toBeTruthy(),
    )
    expect(document.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('danger')
  })
})
