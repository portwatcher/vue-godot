// Asks npm which packages this GitHub Actions workflow may publish, before the
// first one is published. npm checks a trusted publisher only at the publish
// itself, so one missing setting would stop a release halfway.
//
// It is the exchange that `npm publish` does itself:
// https://api-docs.npmjs.com/#tag/OIDC

const registry = 'https://registry.npmjs.org'

/** The command that lets this workflow publish an existing package. npm drops the setting when nothing is published within 2 days. */
export function trustCommand(name) {
  return `npm trust github ${name} --file publish.yml --repo portwatcher/vue-godot --allow-publish`
}

async function workflowIdentity(request, env) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL)
  url.searchParams.set('audience', `npm:${new URL(registry).hostname}`)
  const response = await request(url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  })
  const value = response.ok ? (await response.json()).value : null
  if (!value) throw new Error(`GitHub gave the workflow no identity token (HTTP ${response.status})`)
  return value
}

/**
 * The names that npm does not let this workflow publish, each with the HTTP
 * status of the refusal. The tokens that npm answers with are not kept. A
 * trusted publisher without the permission for `npm publish` is not noticed.
 */
export async function untrustedPackages(names, { request = fetch, env = process.env } = {}) {
  const identity = await workflowIdentity(request, env)
  const refused = []
  for (const name of names) {
    const response = await request(
      `${registry}/-/npm/v1/oidc/token/exchange/package/${name.replace('/', '%2f')}`,
      { method: 'POST', headers: { Accept: 'application/json', Authorization: `Bearer ${identity}` } },
    )
    if (response.status >= 500) throw new Error(`npm could not say whether ${name} trusts this workflow (HTTP ${response.status})`)
    if (!response.ok) refused.push({ name, status: response.status })
    await response.body?.cancel()
  }
  return refused
}
