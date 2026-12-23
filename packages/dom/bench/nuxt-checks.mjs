// Starts the client bundle of `bench/nuxt` and follows its links. The same steps run in Node on `FakeHost` and in Godot.
// The expected values are those of Chrome with the same build.

/**
 * `start` loads the bundle, `press` taps on an element, `wait` gives the app time for an update.
 * Returns the checks as `{ name, passed, found }`.
 */
export async function checkLinks({ document, start, press, wait }) {
  const opened = []
  document.onNavigate = ({ href, target }) => opened.push([href, target])
  window.__NUXT__ = { config: { public: {}, app: { baseURL: '/', buildId: 'test', buildAssetsDir: '/_nuxt/', cdnURL: '' } }, data: {}, state: {}, once: [], serverRendered: false }
  document.body.innerHTML = '<div id="__nuxt"></div><div id="teleports"></div><script type="application/json" data-nuxt-data="nuxt-app" data-ssr="false" id="__NUXT_DATA__">[{"serverRendered":1},false]</script>'
  await start()
  await wait(200)

  const link = (id) => document.getElementById(id)
  const tap = async (id) => {
    await press(link(id).firstElementChild ?? link(id))
    await wait(60)
  }
  const seen = () => [document.querySelector('h1')?.textContent, location.pathname + location.search + location.hash]
  const checks = []
  const check = (name, found, expected) => checks.push({ name, passed: JSON.stringify(found) === JSON.stringify(expected), found: JSON.stringify(found) })
  check('the app is mounted', seen(), ['Home', '/'])
  check('addresses', ['next', 'object', 'outside', 'blank'].map((id) => link(id).getAttribute('href')), ['/next?q=1#part', '/item/7', 'https://example.test/page', '/next'])
  check('active class', [link('home').className, link('next').className], ['router-link-active router-link-exact-active', ''])
  check('rel of an outside link', link('outside').getAttribute('rel'), 'noopener noreferrer')
  await tap('next')
  check('a tap on the content of a link', [...seen(), link('next').className], ['Next 1', '/next?q=1#part', 'on router-link-exact-active'])
  await tap('object')
  check('a route object', seen(), ['Item 7', '/item/7'])
  const { length } = history
  await tap('replace')
  check('replace', [...seen(), history.length], ['Item 8', '/item/8', length])
  await tap('custom')
  check('custom with navigate()', [...seen(), link('custom').dataset.active], ['Item 9', '/item/9', 'true'])
  await tap('stopped')
  // The own listener of the link runs first, so the page changes all the same. Chrome does so too.
  check('a listener of the page on the link', [...seen(), link('stopped').textContent], ['Next ', '/next', 'Stopped 1'])
  history.back()
  await wait(60)
  check('back', seen(), ['Item 9', '/item/9'])
  await tap('outside')
  await tap('blank')
  check('outside links go to the app', [opened, seen()[1]], [[['https://example.test/page', ''], [`${location.origin}/next`, '_blank']], '/item/9'])
  return checks
}
