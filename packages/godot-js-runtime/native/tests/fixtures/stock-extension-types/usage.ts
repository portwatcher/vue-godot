// Type-checked by the stock smoke against declarations that
// `generate-types --godot <bin> --project <stock-extension>` produced.
import {
  FixtureActor,
  FixtureActorChild,
  FixtureData,
  FixtureService,
  FixtureTool,
  Node,
  type Integer,
} from 'godot'

const actor = new FixtureActor()
const node: Node = actor
const greeting: string = actor.greet('JS')
const withSuffix: string = actor.greet('JS', '?')
const sum: Integer = actor.add(1)
const described: string = FixtureActor.describe(3)
const mood: FixtureActor.Mood = FixtureActor.Mood.MOOD_HAPPY
const maximum: Integer = FixtureActor.MAX_LEVEL
actor.label = 'typed'
actor.data = FixtureData.make(2)
actor.pinged.connect
const child: FixtureActor = new FixtureActorChild()
const childOnly: string = new FixtureActorChild().child_only()
const toolName: string = new FixtureTool().tool_name()
const notified: Integer = FixtureService.notify('text')
const channel: FixtureService.Channel = FixtureService.Channel.CHANNEL_SIDE
// @ts-expect-error read-only property
actor.ping_count = 1
// @ts-expect-error argument type
actor.greet(1)
// @ts-expect-error singletons are not constructible
new FixtureService()

export {
  node,
  greeting,
  withSuffix,
  sum,
  described,
  mood,
  maximum,
  child,
  childOnly,
  toolName,
  notified,
  channel,
}
