// Exported-application check for classes of other GDExtensions: the
// export must ship both fixture libraries and godot-js-runtime must reflect them.
import {
  Engine,
  FixtureActor,
  FixtureActorChild,
  FixtureMaterial,
  FixtureService,
  FixtureTool,
  MeshInstance3D,
  Node,
  OS,
  StandardMaterial3D,
  print,
} from 'godot'
import { runtimeVersion } from 'godot-js'

const exportSmokeFeature = 'godot_js_runtime_export_smoke'
const exportSuccessMarker = '[godot-js-runtime-export] EXTENSIONS PASS'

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
    // Object-typed properties accept subclasses, also of other GDExtensions.
    const material = new FixtureMaterial()
    actor.skin = new StandardMaterial3D()
    actor.skin = material
    check(actor.skin instanceof FixtureMaterial, 'reflected object property')
    actor.set_skin(material)
    check(actor.get_skin() instanceof FixtureMaterial, 'reflected object argument')
    const mesh = new MeshInstance3D()
    mesh.material_override = material
    check(mesh.material_override instanceof FixtureMaterial, 'engine object property')
    mesh.free()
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
