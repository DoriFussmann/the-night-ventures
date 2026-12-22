/**
 * Fan-Out › additions to an existing article: the work that needs a key. Three actions behind `/api/fan-out`:
 *   action_modify        an action "upgrade an existing article" → a draft set of additions (one AI call)
 *   modification_send    a draft → published: one commit merged into the site's live branch (a pull request is its record)
 *   modification_publish additions left waiting as a pull request → merged
 *   modification_discard a draft → discarded; the action can be sent again
 *
 * The site is reached through the helpers Article Updates uses (`wire-internal-links/github.js`), unchanged.
 * Additions publish straight from TNV (CEO, 2026-12-22): they are verified add-only before anything is written.
 * Everything that touches the network comes in through `deps`, so the tests run on an in-memory database.
 */
import { ARTICLE_CONTENT_DIR, commitFiles, createOctokit, githubErrorMessage, loadLiveArticles, mergeBranch, openPullRequest, readDestination } from '../wire-internal-links/github.js'
import { parseArticleMarkdown, todayIso } from '../wire-internal-links/plan.js'
import { checkProjectContract } from '../contract/projectContract.js'
import { bumpUpdatedDate } from '../article-updates/wts.js'
import { demoteArticleMarkdownH1 } from '../demoteBodyH1.js'
import { additionsBranchName, branchSlug, buildModifyPrompt, modifiable, modificationMarkdown, modificationRow, modifiedFile, parseModify, slugOfUrl } from './modify.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,200}$/
/** The only files a modification is read from or written to: one article file of the site. */
const ARTICLE_PATH_RE = new RegExp(`^${ARTICLE_CONTENT_DIR}/[^/]+\\.md$`)
/** A row left in `sending` this long was abandoned (the function died): it may be discarded. */
export const STALE_SENDING_MS = 10 * 60 * 1000
const UNIQUE = '23505'
const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v))
const now = () => new Date().toISOString()

export class ModifyError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
const uuid = (v, name) => {
  const s = str(v).trim()
  if (!UUID_RE.test(s)) throw new ModifyError(`${name} must be a UUID`)
  return s
}

/* ---------- the site ---------- */

/** The company's site repository, as Publish to Site is set up for it. */
export async function siteDestination(supabase, companyId) {
  const { data, error } = await supabase.from('companies').select('github_owner, github_repo, github_token_key').eq('id', companyId).maybeSingle()
  if (error) throw error
  if (!str(data?.github_owner).trim() || !str(data?.github_repo).trim()) throw new ModifyError('This company has no site repository set. Add it in AEO Playbook › Company first.')
  const dest = readDestination({ owner: data.github_owner, repo: data.github_repo, tokenKey: data.github_token_key, branch: 'main' })
  if (dest.error) throw new ModifyError(`The site repository cannot be reached: ${dest.error}.`, dest.status === 500 ? 500 : 400)
  return dest
}

const decode = (data) => Buffer.from(str(data?.content).replace(/\n/g, ''), 'base64').toString('utf8')

/** The site as the three things this needs of it. One Octokit client per destination. */
export function githubSite(dest) {
  const octokit = createOctokit(dest)
  const one = async (path) => {
    try {
      const { data } = await octokit.repos.getContent({ owner: dest.owner, repo: dest.repo, path, ref: dest.targetBranch })
      if (Array.isArray(data) || data?.type !== 'file') return null
      const raw = decode(data)
      const parsed = parseArticleMarkdown(raw, path)
      return parsed.ok ? { ...parsed, path, sha: data.sha } : null
    } catch (err) {
      if (err?.status === 404) return null
      throw err
    }
  }
  return {
    /** The live article with this slug: its file by name, else the article whose frontmatter carries the slug. */
    async load(slug, path = '') {
      // A path is used only when it is an article file: the row that carries it can be written from the browser.
      const direct = (ARTICLE_PATH_RE.test(str(path)) && (await one(path))) || (await one(`${ARTICLE_CONTENT_DIR}/${slug}.md`))
      if (direct && direct.slug === slug) return direct
      const all = await loadLiveArticles(octokit, dest)
      return all.find((a) => a.slug === slug) || null
    },
    /** Refuses a site whose seo-core version TNV cannot safely write to. */
    async contract() {
      const c = await checkProjectContract(octokit, dest)
      return c.ok ? '' : str(c.body?.error || c.body?.message || 'This site cannot be written to from here (its core version is not supported).')
    },
    /**
     * One file on its own branch, recorded as a pull request, then merged into the live branch (CEO, 2026-12-22:
     * additions publish from TNV, no step on GitHub). If GitHub refuses the merge, the pull request stays open
     * and the answer says so.
     */
    async send(file, { branch, title, body }) {
      const committed = await commitFiles(octokit, dest, [file], { message: title, branchName: branch })
      let url = ''
      try { url = str(await openPullRequest(octokit, dest, committed.branchName, { title, body })) } catch { /* the record is optional: the merge below is what publishes */ }
      try {
        const merge = await mergeBranch(octokit, dest, committed.branchName, title)
        return { branch: committed.branchName, url, merged: true, sha: str(merge?.sha) }
      } catch (err) {
        if (!url) throw err
        return { branch: committed.branchName, url, merged: false, error: githubErrorMessage(err) }
      }
    },
    /** Where the pull request of a branch stands on GitHub: merged, open or closed. '' when the branch has none. Looked up by the branch, never by an address kept on the row. */
    async state(branch) {
      const { data } = await octokit.pulls.list({ owner: dest.owner, repo: dest.repo, head: `${dest.owner}:${branch}`, base: dest.targetBranch, state: 'all', per_page: 5 })
      const pr = list(data).find((x) => x?.head?.ref === branch) || null
      return pr ? (pr.merged_at ? 'merged' : str(pr.state)) : ''
    },
    /** Closes the open pull request of a branch and removes the branch. Best effort: used when waiting additions are discarded. */
    async close(branch) {
      const { data } = await octokit.pulls.list({ owner: dest.owner, repo: dest.repo, head: `${dest.owner}:${branch}`, base: dest.targetBranch, state: 'open', per_page: 5 })
      for (const pr of list(data).filter((x) => x?.head?.ref === branch)) await octokit.pulls.update({ owner: dest.owner, repo: dest.repo, pull_number: pr.number, state: 'closed' })
      await octokit.git.deleteRef({ owner: dest.owner, repo: dest.repo, ref: `heads/${branch}` }).catch(() => {})
    },
    /**
     * Merges a branch of additions that was left as a pull request. Only when the branch changes that one article
     * file and takes at most two lines out of it (the updated date, and a last line that had no line break): anything else is not these additions.
     */
    async merge(branch, path) {
      const { data } = await octokit.repos.compareCommitsWithBasehead({ owner: dest.owner, repo: dest.repo, basehead: `${dest.targetBranch}...${branch}` })
      const files = list(data?.files)
      if (files.length !== 1 || files[0].filename !== path || files[0].status !== 'modified' || Number(files[0].deletions) > 2) throw new ModifyError('The branch on GitHub holds more than these additions. Open the pull request and check it there.', 409)
      const merge = await mergeBranch(octokit, dest, branch, `Additions (${branch})`)
      return { sha: str(merge?.sha) }
    },
  }
}

/* ---------- action → draft additions ---------- */

/**
 * @param {object} deps
 * @param {(prompt: string, maxTokens: number, client?: object) => Promise<{ text: string }>} deps.ask the AI
 * @param {(url: string) => Promise<{ ok: boolean, text: string }>} deps.readPage a public page, as text
 * @param {(supabase, companyId) => Promise<object[]>} deps.companyActions the company's list, as the page shows it
 * @param {(supabase, companyId) => Promise<object[]>} deps.loadBrands
 * @param {(supabase) => Promise<object>} deps.loadSettings the engine's settings (the prompt template)
 * @param {(supabase, companyId) => Promise<object>} [deps.site] the site (`githubSite`), for tests
 */
export async function actionModify(supabase, companyId, body, deps) {
  const id = uuid(body.actionId, 'actionId')
  const { data: action, error } = await supabase.from('fo_actions').select('*').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (error) throw error
  const no = modifiable(action)
  if (no) throw new ModifyError(no, action ? 400 : 404)

  const answer = async (modification, extra = {}) => ({ modification, ...extra, actions: await deps.companyActions(supabase, companyId) })
  const open = async () => {
    const { data } = await supabase.from('aeo_modifications').select('id, slug, title, status, additions, pr_url, source, created_at').eq('company_id', companyId).eq('action_id', id).in('status', ['draft', 'sending', 'sent']).order('created_at', { ascending: false }).limit(1)
    return list(data)[0] || null
  }
  const linkOf = (row) => ({ id: row.id, slug: row.slug, title: row.title, status: row.status, additions: list(row.additions).length, pr_url: str(row.pr_url), ...(row.status === 'sent' ? { published: Boolean(row.source?.published_at) } : {}), at: row.created_at || now() })
  const keep = async (link) => {
    const { data: fresh } = await supabase.from('fo_actions').select('spec').eq('id', id).eq('company_id', companyId).maybeSingle()
    if (!fresh || (fresh.spec?.modification?.id === link.id && fresh.spec.modification.status === link.status && Boolean(fresh.spec.modification.published) === Boolean(link.published))) return
    const upd = await supabase.from('fo_actions').update({ spec: { ...(fresh.spec || {}), modification: link }, updated_at: now() }).eq('id', id).eq('company_id', companyId)
    if (upd.error) throw upd.error
  }
  const was = await open()
  // The link on the action is written again when it was lost (a write that failed, a pass that replaced the spec).
  if (was) { await keep(linkOf(was)); return answer(linkOf(was), { existed: true }) }

  const url = str(action.spec?.target_url || action.page)
  const slug = slugOfUrl(url)
  if (!SLUG_RE.test(slug)) throw new ModifyError('The page of this action is not an article of the site.')
  const [brands, settings] = await Promise.all([deps.loadBrands(supabase, companyId), deps.loadSettings(supabase)])
  const own = brands.find((b) => b.is_own)
  if (!own) throw new ModifyError('No brand of this company is on the tracked list. Add it in AEO Playbook › Prompt Tests first.')
  const host = (() => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, '') } catch { return '' } })()
  const mine = list(own.domains).map((d) => str(d).toLowerCase().replace(/^www\./, '')).filter(Boolean)
  if (!host || !mine.some((d) => host === d || host.endsWith(`.${d}`))) throw new ModifyError('The page of this action is not on this company\'s site.')

  const site = deps.site ? await deps.site(supabase, companyId) : githubSite(await siteDestination(supabase, companyId))
  let article
  try {
    article = await site.load(slug)
  } catch (err) {
    throw new ModifyError(`The site's repository could not be read: ${githubErrorMessage(err)}`, 502)
  }
  if (!article) throw new ModifyError(`No article "${slug}" was found in the site's repository. It may be a core page: those are changed by hand.`, 404)
  if (article.data?.draft === true) throw new ModifyError('This article is a draft on the site. It is changed where it is written, not here.')

  const cited = list(action.spec?.winning_pages).filter((p) => /^https?:\/\//.test(str(p?.url))).slice(0, 3)
  const citedPages = await Promise.all(cited.map(async (p) => ({ url: p.url, runs: p.runs, ...(await deps.readPage(p.url).catch(() => ({ ok: false, text: '' }))) })))
  const request = buildModifyPrompt({ company: own.name, action, article: { title: article.data?.title || slug, url, body: article.body }, citedPages, template: settings.prompt_modify })
  const { text } = await deps.ask(request, 5000, { timeout: 110_000, maxRetries: 1 })
  let parsed
  try {
    parsed = parseModify(text, { body: article.body })
  } catch (err) {
    throw new ModifyError(err?.message || 'The additions came back incomplete. Try again.', 502)
  }

  // Asked twice at once (two tabs, two people): the one that finished first stands.
  const codes = list(action.evidence).map((e) => e.code)
  const row = modificationRow({ companyId, action, article: { slug, path: article.path, url, title: article.data?.title || slug, body: article.body, sha: article.sha }, additions: parsed.additions, codes })
  const ins = await supabase.from('aeo_modifications').insert(row).select('id, slug, title, status, additions, pr_url, source, created_at').single()
  if (ins.error) {
    if (ins.error.code === UNIQUE) {
      const first = await open()
      if (first) { await keep(linkOf(first)); return answer(linkOf(first), { existed: true }) }
    }
    throw ins.error
  }
  const made = linkOf(ins.data)
  await keep(made)
  return answer(made, { existed: false, refused: parsed.refused })
}

/* ---------- draft → pull request ---------- */

async function loadModification(supabase, companyId, id) {
  const { data, error } = await supabase.from('aeo_modifications').select('*').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (error) throw error
  if (!data) throw new ModifyError('These additions no longer exist. Reload the page.', 404)
  return data
}

/** What the action keeps of its modification, after a change of the row. */
async function relink(supabase, companyId, row, patch) {
  if (!UUID_RE.test(str(row.action_id))) return
  const { data } = await supabase.from('fo_actions').select('spec').eq('id', row.action_id).eq('company_id', companyId).maybeSingle()
  if (!data || data.spec?.modification?.id !== row.id) return
  const spec = { ...(data.spec || {}) }
  if (patch === null) delete spec.modification
  else spec.modification = { ...spec.modification, ...patch }
  await supabase.from('fo_actions').update({ spec, updated_at: now() }).eq('id', row.action_id).eq('company_id', companyId)
}

/**
 * Sends a draft to the site: the article is read again as it is now, the additions that are on are placed in it,
 * and the file goes on its own branch as a pull request. Nothing is merged. If an addition no longer fits (the
 * article changed since), nothing is sent and the answer says which.
 */
export async function modificationSend(supabase, companyId, body, deps = {}) {
  const id = uuid(body.modificationId, 'modificationId')
  const row = await loadModification(supabase, companyId, id)
  if (row.status === 'sent') return { modification: row, existed: true, published: Boolean(row.source?.published_at) }
  if (row.status !== 'draft') throw new ModifyError(row.status === 'sending' ? 'These additions are being sent. Reload in a moment.' : 'These additions were discarded.', 409)
  if (!list(row.additions).some((a) => a && a.on !== false)) throw new ModifyError('Every addition is turned off: there is nothing to send.')
  if (!SLUG_RE.test(str(row.slug))) throw new ModifyError('These additions name no article.')

  const site = deps.site ? await deps.site(supabase, companyId) : githubSite(await siteDestination(supabase, companyId))
  // Claimed first, so two clicks (or two people) open one pull request. The row as claimed is the one sent: an
  // edit saved a moment before is in it, one saved after is refused by the page (the row is no longer a draft).
  const claim = await supabase.from('aeo_modifications').update({ status: 'sending', updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', 'draft').select('*')
  if (claim.error) throw claim.error
  const mine = list(claim.data)[0]
  if (!mine) throw new ModifyError('These additions are being sent. Reload in a moment.', 409)
  const release = () => supabase.from('aeo_modifications').update({ status: 'draft', updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', 'sending')

  let sent = null
  try {
    if (!list(mine.additions).some((a) => a && a.on !== false)) throw new ModifyError('Every addition is turned off: there is nothing to send.')
    const refusal = await site.contract()
    if (refusal) throw new ModifyError(refusal, 409)
    const article = await site.load(mine.slug, mine.path)
    if (!article) throw new ModifyError(`The article "${mine.slug}" is no longer in the site's repository.`, 404)
    if (!ARTICLE_PATH_RE.test(str(article.path)) || article.slug !== mine.slug) throw new ModifyError('The file found for these additions is not this article. Nothing was sent.', 409)
    if (article.data?.draft === true) throw new ModifyError('This article is now a draft on the site. Nothing was sent.', 409)
    const made = modifiedFile(article.raw, article.body, mine.additions, { isoDate: todayIso(), bumpDate: bumpUpdatedDate })
    if (!made.ok) throw new ModifyError(`Nothing was sent. ${made.error}`, 409)
    if (made.refused.length) {
      const n = (rid) => list(mine.additions).findIndex((a) => a?.id === rid) + 1
      throw new ModifyError(`Nothing was sent: ${made.refused.map((r) => `addition ${n(r.id) || r.id} no longer fits (${r.reason})`).join('; ')}. Turn it off or change it, then send again.`, 409)
    }
    // Every article file written to a site passes the publisher's heading guard, which rewrites a "# " heading in
    // the text. If it would change this file, the article's own text would change: nothing is sent.
    if (demoteArticleMarkdownH1(made.content) !== made.content) throw new ModifyError('Nothing was sent: the article has a "# " heading in its text, which the site\'s publisher would rewrite. Fix that in the article first.', 409)
    const title = `Additions to "${str(article.data?.title || mine.title || mine.slug).replace(/\s+/g, ' ').slice(0, 120)}"`
    sent = await site.send({ path: article.path, content: made.content, slug: mine.slug }, {
      branch: additionsBranchName(mine.slug),
      title,
      body: [`Adds ${made.applied.length} ${made.applied.length === 1 ? 'block' : 'blocks'} to \`${article.path}\`. Nothing of the article is rewritten, removed, retitled or moved; \`updatedDate\` is set to today.`, '', 'Opened from The Night Ventures › AEO Generation › Modifications.', '', modificationMarkdown({ ...mine, status: 'draft' }).slice(0, 20000)].join('\n'),
    })
  } catch (err) {
    await release()
    if (err instanceof ModifyError) throw err
    throw new ModifyError(`The additions could not be published: ${githubErrorMessage(err)}`, 502)
  }
  // The change is on GitHub: from here the row is never given back as a draft (a second send would publish twice).
  // `merged` false only when GitHub refused the merge and the pull request stays open.
  const published = sent.merged !== false
  let saved = null
  for (let attempt = 0; attempt < 3 && !saved; attempt += 1) {
    const upd = await supabase.from('aeo_modifications').update({ status: 'sent', branch: sent.branch, pr_url: str(sent.url), sent_at: now(), updated_at: now(), source: { ...(mine.source || {}), ...(published ? { published_at: now(), commit: str(sent.sha) } : { publish_error: str(sent.error).slice(0, 300) }) } }).eq('id', id).eq('company_id', companyId).select('*')
    saved = upd.error ? null : list(upd.data)[0] || null
  }
  if (!saved) throw new ModifyError(`${published ? 'The additions were published' : 'A pull request was opened'}${sent.url ? ` (${str(sent.url)})` : ''} but could not be recorded here. Do not publish again: reload, and discard these additions.`, 500)
  await relink(supabase, companyId, mine, { status: 'sent', pr_url: str(sent.url), published }).catch(() => {})
  return { modification: saved, existed: false, published, ...(published ? {} : { note: `GitHub did not accept the merge (${str(sent.error) || 'no reason given'}). The change waits as a pull request.` }) }
}

/** Discards a draft, or additions that were sent and never published. Its action is free to be sent again. Published ones stay. */
export async function modificationDiscard(supabase, companyId, body, deps = {}) {
  const id = uuid(body.modificationId, 'modificationId')
  const row = await loadModification(supabase, companyId, id)
  if (row.status === 'discarded') return { modification: row }
  if (row.status === 'sent' && row.source?.published_at) throw new ModifyError('These additions are published: they are part of the article now.', 409)
  // Sent but never published (the merge was refused, or the pull request was closed): set aside, and its pull
  // request and branch on GitHub are closed with it, as far as that works.
  const waiting = row.status === 'sent'
  // A send that never finished (the function died) leaves the row in `sending`: after a while it may be discarded.
  const stale = row.status === 'sending' && Date.now() - new Date(row.updated_at || 0).getTime() > STALE_SENDING_MS
  if (row.status !== 'draft' && !stale && !waiting) throw new ModifyError('These additions are being sent. Reload in a moment.', 409)
  const upd = await supabase.from('aeo_modifications').update({ status: 'discarded', updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', row.status).select('*')
  if (upd.error) throw upd.error
  if (!list(upd.data).length) throw new ModifyError('These additions changed meanwhile. Reload the page.', 409)
  await relink(supabase, companyId, row, null)
  if (waiting && additionsBranchOf(row)) {
    try {
      const site = deps.site ? await deps.site(supabase, companyId) : githubSite(await siteDestination(supabase, companyId))
      await site.close(row.branch)
    } catch { /* the row is set aside either way; a pull request left open is closed on GitHub */ }
  }
  return { modification: upd.data[0] }
}

/** A branch of additions as this tool names it, for this article. The row that carries it can be written from the browser. */
const additionsBranchOf = (row) => new RegExp(`^additions/\\d{4}-\\d{2}-\\d{2}-\\d{4,6}-${branchSlug(row.slug)}$`).test(str(row.branch)) && Boolean(branchSlug(row.slug))

/**
 * Publishes additions that were sent as a pull request and are still waiting on GitHub: merges their branch into
 * the live branch. If the pull request was merged on GitHub meanwhile, it is only recorded; if it was closed, it says so.
 */
export async function modificationPublish(supabase, companyId, body, deps = {}) {
  const id = uuid(body.modificationId, 'modificationId')
  const row = await loadModification(supabase, companyId, id)
  if (row.status !== 'sent') throw new ModifyError('Only additions that were sent can be published this way.', 409)
  if (row.source?.published_at) return { modification: row, existed: true, published: true }
  if (!SLUG_RE.test(str(row.slug)) || !additionsBranchOf(row)) throw new ModifyError('These additions name no branch of their own. Open the pull request on GitHub instead.', 409)
  const path = `${ARTICLE_CONTENT_DIR}/${row.slug}.md`
  if (str(row.path) !== path) throw new ModifyError('These additions name a file that is not this article. Open the pull request on GitHub instead.', 409)
  const site = deps.site ? await deps.site(supabase, companyId) : githubSite(await siteDestination(supabase, companyId))
  let commit = ''
  try {
    const state = await site.state(row.branch)
    if (state === 'closed') throw new ModifyError('The pull request was closed on GitHub without being merged. Discard these additions, then make new ones from Fan-Out if they are still wanted.', 409)
    if (state !== 'merged') {
      const refusal = await site.contract()
      if (refusal) throw new ModifyError(refusal, 409)
      commit = (await site.merge(row.branch, path)).sha
    }
  } catch (err) {
    if (err instanceof ModifyError) throw err
    throw new ModifyError(`The additions could not be published: ${githubErrorMessage(err)}`, 502)
  }
  const source = { ...(row.source || {}), published_at: now(), commit }
  delete source.publish_error
  const upd = await supabase.from('aeo_modifications').update({ source, updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', 'sent').select('*')
  if (upd.error) throw upd.error
  await relink(supabase, companyId, row, { published: true }).catch(() => {})
  return { modification: list(upd.data)[0] || { ...row, source }, existed: false, published: true }
}
