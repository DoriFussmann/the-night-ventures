/**
 * Fan-Out › additions to an existing article: the work that needs a key. Three actions behind `/api/fan-out`:
 *   action_modify        an action "upgrade an existing article" → a draft set of additions (one AI call)
 *   modification_send    a draft → a pull request on the site's repository (never a merge)
 *   modification_discard a draft → discarded; the action can be sent again
 *
 * The site is reached through the helpers Article Updates uses (`wire-internal-links/github.js`), unchanged:
 * a change to a live article is committed to its own branch and opened as a pull request for review.
 * Everything that touches the network comes in through `deps`, so the tests run on an in-memory database.
 */
import { ARTICLE_CONTENT_DIR, commitFiles, createOctokit, githubErrorMessage, loadLiveArticles, openPullRequest, readDestination } from '../wire-internal-links/github.js'
import { parseArticleMarkdown, todayIso } from '../wire-internal-links/plan.js'
import { checkProjectContract } from '../contract/projectContract.js'
import { bumpUpdatedDate } from '../article-updates/wts.js'
import { additionsBranchName, buildModifyPrompt, modifiable, modificationMarkdown, modificationRow, modifiedFile, parseModify, slugOfUrl } from './modify.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,200}$/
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
      const direct = (path && (await one(path))) || (await one(`${ARTICLE_CONTENT_DIR}/${slug}.md`))
      if (direct && direct.slug === slug) return direct
      const all = await loadLiveArticles(octokit, dest)
      return all.find((a) => a.slug === slug) || null
    },
    /** Refuses a site whose seo-core version TNV cannot safely write to. */
    async contract() {
      const c = await checkProjectContract(octokit, dest)
      return c.ok ? '' : str(c.body?.error || c.body?.message || 'This site cannot be written to from here (its core version is not supported).')
    },
    /** One file on its own branch, opened as a pull request. Never merged here. */
    async send(file, { branch, title, body }) {
      const committed = await commitFiles(octokit, dest, [file], { message: title, branchName: branch })
      const url = await openPullRequest(octokit, dest, committed.branchName, { title, body })
      return { branch: committed.branchName, url }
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
    const { data } = await supabase.from('aeo_modifications').select('id, slug, title, status, additions, pr_url, created_at').eq('company_id', companyId).eq('action_id', id).in('status', ['draft', 'sending', 'sent']).order('created_at', { ascending: false }).limit(1)
    return list(data)[0] || null
  }
  const linkOf = (row) => ({ id: row.id, slug: row.slug, title: row.title, status: row.status, additions: list(row.additions).length, pr_url: str(row.pr_url), at: row.created_at || now() })
  const was = await open()
  if (was) return answer(linkOf(was), { existed: true })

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
  const { text } = await deps.ask(request, 5000, { timeout: 180_000, maxRetries: 1 })
  let parsed
  try {
    parsed = parseModify(text, { body: article.body })
  } catch (err) {
    throw new ModifyError(err?.message || 'The additions came back incomplete. Try again.', 502)
  }

  // Asked twice at once (two tabs, two people): the one that finished first stands.
  const codes = list(action.evidence).map((e) => e.code)
  const row = modificationRow({ companyId, action, article: { slug, path: article.path, url, title: article.data?.title || slug, body: article.body, sha: article.sha }, additions: parsed.additions, codes })
  const ins = await supabase.from('aeo_modifications').insert(row).select('id, slug, title, status, additions, pr_url, created_at').single()
  if (ins.error) {
    if (ins.error.code === UNIQUE) {
      const first = await open()
      if (first) return answer(linkOf(first), { existed: true })
    }
    throw ins.error
  }
  const made = linkOf(ins.data)
  const { data: fresh } = await supabase.from('fo_actions').select('spec').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (fresh) {
    const upd = await supabase.from('fo_actions').update({ spec: { ...(fresh.spec || {}), modification: made }, updated_at: now() }).eq('id', id).eq('company_id', companyId)
    if (upd.error) throw upd.error
  }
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
  if (row.status === 'sent') return { modification: row, existed: true }
  if (row.status !== 'draft') throw new ModifyError(row.status === 'sending' ? 'These additions are being sent. Reload in a moment.' : 'These additions were discarded.', 409)
  if (!list(row.additions).some((a) => a && a.on !== false)) throw new ModifyError('Every addition is turned off: there is nothing to send.')
  if (!SLUG_RE.test(str(row.slug))) throw new ModifyError('These additions name no article.')

  const site = deps.site ? await deps.site(supabase, companyId) : githubSite(await siteDestination(supabase, companyId))
  // Claimed first, so two clicks (or two people) open one pull request.
  const claim = await supabase.from('aeo_modifications').update({ status: 'sending', updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', 'draft').select('id')
  if (claim.error) throw claim.error
  if (!list(claim.data).length) throw new ModifyError('These additions are being sent. Reload in a moment.', 409)
  const release = () => supabase.from('aeo_modifications').update({ status: 'draft', updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', 'sending')

  try {
    const refusal = await site.contract()
    if (refusal) throw new ModifyError(refusal, 409)
    const article = await site.load(row.slug, row.path)
    if (!article) throw new ModifyError(`The article "${row.slug}" is no longer in the site's repository.`, 404)
    if (article.data?.draft === true) throw new ModifyError('This article is now a draft on the site. Nothing was sent.', 409)
    const made = modifiedFile(article.raw, article.body, row.additions, { isoDate: todayIso(), bumpDate: bumpUpdatedDate })
    if (!made.ok) throw new ModifyError(`Nothing was sent. ${made.error}`, 409)
    if (made.refused.length) {
      const n = (rid) => list(row.additions).findIndex((a) => a?.id === rid) + 1
      throw new ModifyError(`Nothing was sent: ${made.refused.map((r) => `addition ${n(r.id) || r.id} no longer fits (${r.reason})`).join('; ')}. Turn it off or change it, then send again.`, 409)
    }
    const title = `Additions to "${str(article.data?.title || row.title || row.slug).slice(0, 120)}"`
    const sent = await site.send({ path: article.path, content: made.content, slug: row.slug }, {
      branch: additionsBranchName(row.slug),
      title,
      body: [`Adds ${made.applied.length} ${made.applied.length === 1 ? 'block' : 'blocks'} to \`${article.path}\`. Nothing of the article is rewritten, removed, retitled or moved; \`updatedDate\` is set to today.`, '', 'Opened from The Night Ventures › AEO Generation › Modifications.', '', modificationMarkdown({ ...row, status: 'draft' }).slice(0, 20000)].join('\n'),
    })
    const upd = await supabase.from('aeo_modifications').update({ status: 'sent', branch: sent.branch, pr_url: str(sent.url), sent_at: now(), updated_at: now() }).eq('id', id).eq('company_id', companyId).select('*').single()
    if (upd.error) throw upd.error
    await relink(supabase, companyId, row, { status: 'sent', pr_url: str(sent.url) })
    return { modification: upd.data, existed: false }
  } catch (err) {
    await release()
    if (err instanceof ModifyError) throw err
    throw new ModifyError(`The pull request could not be opened: ${githubErrorMessage(err)}`, 502)
  }
}

/** Discards a draft. Its action is free to be sent again. A sent one stays as it is (its pull request is on GitHub). */
export async function modificationDiscard(supabase, companyId, body) {
  const id = uuid(body.modificationId, 'modificationId')
  const row = await loadModification(supabase, companyId, id)
  if (row.status === 'discarded') return { modification: row }
  if (row.status !== 'draft') throw new ModifyError(row.status === 'sent' ? 'These additions were sent: close the pull request on GitHub instead.' : 'These additions are being sent. Reload in a moment.', 409)
  const upd = await supabase.from('aeo_modifications').update({ status: 'discarded', updated_at: now() }).eq('id', id).eq('company_id', companyId).eq('status', 'draft').select('*')
  if (upd.error) throw upd.error
  if (!list(upd.data).length) throw new ModifyError('These additions changed meanwhile. Reload the page.', 409)
  await relink(supabase, companyId, row, null)
  return { modification: upd.data[0] }
}
