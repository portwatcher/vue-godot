// Exported-application check for classes of other GDExtensions: the
// export must ship both fixture libraries and GodotJS must reflect them.
import {
  Engine,
  FixtureActor,
  FixtureActorChild,
  FixtureService,
  FixtureTool,
  Node,
  OS,
  print,
} from 'godot'
import { runtimeVersion } from 'godot-js'

const exportSmokeFeature = 'godotjs_export_smoke'
const exportSuccessMarker = '[godotjs-export] EXTENSIONS PASS'

function check(condition, message) {
  if (!condition) {
    throw new Error(`Exported extension class check failed: ${message}`)
  }
}

export default class ExtensionsExportProbe extends Node {
  _ready() {
    const actor = new FixtureActorChild()
    check(actor instanceof FixtureActor, 'extension inheritance')
    check(actor.greet('export') === 'Hello export!', 'default argument')
    check(actor.child_only() === 'child', 'child method')
    check(FixtureActor.describe(4) === 'fixture:4', 'static method')
    check(FixtureActor.Mood.MOOD_ANGRY === 2, 'enum')
    let pinged = ''
    actor.pinged.connect((message) => {
      pinged = message
    })
    actor.ping('signal')
    check(pinged === 'signal', 'signal')
    actor.free()
    check(new FixtureTool().twice(4) === 8, 'second GDExtension')
    check(FixtureService.notify('abc') === 3, 'GDExtension singleton')
    if (OS.has_feature(exportSmokeFeature)) {
      const godotVersion = String(Engine.get_version_info().get('string'))
      print(
        `${exportSuccessMarker} runtime=${runtimeVersion()} godot=${godotVersion} platform=${OS.get_name()}`,
      )
      if (OS.get_name() !== 'Web') this.get_tree().quit(0)
    }
  }
}
