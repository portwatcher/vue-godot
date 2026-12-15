import { FixtureActorChild } from 'godot'

// A JavaScript script whose base is a class of another GDExtension.
export default class Pet extends FixtureActorChild {
  generation() {
    return 1
  }

  describe_self() {
    return `js:${super.describe_self()}`
  }
}
