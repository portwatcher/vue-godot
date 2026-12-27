// Keys in the text fields of a mounted app.
import '@vue-godot/browser/register'
import { htmlPlugin, Input, Textarea } from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import {
  defineComponent,
  h,
  ref,
  shallowRef,
  type Component,
  type Ref,
} from '@vue/runtime-core'
import { Camera3D, Control, Key, LineEdit, TextEdit, Vector2 } from 'godot'
import {
  equal,
  frames,
  Player,
  root,
} from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'

const { KEY_LEFT, KEY_BACKSPACE, KEY_ENTER, KEY_SPACE, KEY_PERIOD } = Key
/** Keys of letters and digits. */
const keysOf = (word: string): number[] =>
  [...word.toUpperCase()].map((letter) => letter.charCodeAt(0))

/** The node of Godot itself, with `:text` and `@text_changed`. */
const nodeOf = (tag: 'LineEdit' | 'TextEdit') =>
  defineComponent({
    name: tag,
    props: { modelValue: { type: String, required: true } },
    emits: ['update:modelValue'],
    setup(props, { emit }) {
      const node = shallowRef<LineEdit | TextEdit | null>(null)
      return () =>
        h(tag, {
          ref: node,
          text: props.modelValue,
          custom_minimum_size: new Vector2(200, 60),
          onText_changed: () => emit('update:modelValue', node.value?.text),
        })
    },
  })

/** One text field of an app, and a person at the keyboard. */
class Desk {
  private readonly parent = new Control()
  private readonly player = new Player(new Camera3D())
  private readonly app

  constructor(component: Component, props: () => Record<string, unknown>) {
    root().add_child(this.parent)
    this.app = createApp({
      render: () =>
        h(component, props()),
    })
    this.app.use(htmlPlugin)
    this.app.mount(this.parent)
  }

  get field(): LineEdit | TextEdit {
    const field = this.parent.get_child(0)
    if (field instanceof LineEdit || field instanceof TextEdit) return field
    throw new Error('no field')
  }

  /** The app and the engine have time after each key, as with a person. */
  async type(...codes: number[]): Promise<void> {
    for (const code of codes) {
      this.player.type(code)
      await frames(2)
    }
  }

  /** All keys in one frame. */
  async typeAtOnce(...codes: number[]): Promise<void> {
    for (const code of codes) this.player.type(code)
    await frames(1)
  }

  close(): void {
    this.app.unmount()
    this.parent.queue_free()
    this.player.camera.free()
  }
}

type Work = (desk: Desk, text: Ref<string>) => Promise<void>

/** With a text of the app, and what the app makes of each text that it gets. */
function withField(
  component: Component,
  work: Work,
  answer: (value: string, before: string) => string = (value) => value,
): () => Promise<void> {
  return async () => {
    // The scene is still starting in the first test.
    await frames(2)
    const text = ref('')
    const desk = new Desk(component, () => ({
      modelValue: text.value,
      'onUpdate:modelValue': (value: string) => {
        text.value = answer(value, text.value)
      },
    }))
    try {
      await frames(2)
      desk.field.grab_focus()
      await frames(1)
      await work(desk, text)
    } finally {
      desk.close()
    }
  }
}

function same(desk: Desk, text: Ref<string>, expected: string, when: string): void {
  equal(text.value, expected, `the text of the app ${when}`)
  equal(desk.field.text, expected, `the text of the field ${when}`)
}

const plain: Work = async (desk, text) => {
  await desk.type(...keysOf('hello'))
  same(desk, text, 'hello', 'after typing')
  await desk.type(KEY_LEFT, KEY_LEFT, KEY_BACKSPACE, ...keysOf('ab'))
  same(desk, text, 'heablo', 'after a change in the middle')
  if (desk.field instanceof LineEdit) desk.field.select(1, 4)
  else desk.field.select(0, 1, 0, 4)
  await desk.type(...keysOf('xy'))
  same(desk, text, 'hxylo', 'after typing over a selection')
  text.value = ''
  await frames(2)
  await desk.type(...keysOf('hi'))
  same(desk, text, 'hi', 'after the app has cleared it')
}

/** An Android keyboard takes the letters of a word away and types them again, all in one frame. */
const composed: Work = async (desk, text) => {
  await desk.type(...keysOf('ab'), KEY_LEFT)
  let before = ''
  for (const word of ['n', 'ni', 'nih', 'niha', 'nihao', 'xy']) {
    await desk.typeAtOnce(
      ...[...before].map(() => KEY_BACKSPACE),
      ...keysOf(word),
    )
    before = word
  }
  await frames(2)
  same(desk, text, 'axyb', 'after a composition')
}

/** An update of the app comes a frame after its key. */
const quick: Work = async (desk, text) => {
  for (const code of keysOf('quickly')) await desk.typeAtOnce(code)
  await frames(2)
  same(desk, text, 'quickly', 'after a key in each frame')
}

const undone: Work = async (desk, text) => {
  await desk.type(...keysOf('one'))
  await desk.type(KEY_SPACE, ...keysOf('two'))
  equal(desk.field.has_undo(), true, 'there is something to undo')
  while (desk.field.has_undo()) {
    if (desk.field instanceof LineEdit) desk.field.menu_option(LineEdit.MenuItems.MENU_UNDO)
    else desk.field.undo()
    await frames(2)
  }
  same(desk, text, '', 'after undoing all')
}

const changed: Work = async (desk, text) => {
  await desk.type(...keysOf('helo'), KEY_LEFT, ...keysOf('l'))
  same(desk, text, 'HELLO', 'in capitals')
  await desk.type(...keysOf('l'))
  same(desk, text, 'HELLLO', 'with a letter behind the last one')
}

const quicklyChanged: Work = async (desk, text) => {
  for (const code of keysOf('quickly')) await desk.typeAtOnce(code)
  await frames(4)
  same(desk, text, 'QUICKLY', 'after a key in each frame')
}

const cut: Work = async (desk, text) => {
  await desk.typeAtOnce(...keysOf('hello'))
  await frames(2)
  same(desk, text, 'hel', 'cut to three letters')
  await desk.type(KEY_BACKSPACE, ...keysOf('y'))
  same(desk, text, 'hey', 'after another letter')
}

/** As in a browser: what the app does not take stays, until the app sets another text. */
const refused: Work = async (desk, text) => {
  await desk.type(...keysOf('12a'))
  equal(text.value, '12', 'the text of the app without the letter')
  equal(desk.field.text, '12a', 'the text of the field with the letter')
  await desk.type(KEY_BACKSPACE, ...keysOf('3'))
  same(desk, text, '123', 'after the letter is gone')
}

const upper = (value: string): string => value.toUpperCase()
const three = (value: string): string => value.slice(0, 3)
const digits = (value: string, before: string): string =>
  /^\d*$/.test(value) ? value : before

const all: [name: string, work: Work, answer?: typeof digits][] = [
  ['letters keep their order', plain],
  ['words of an Android keyboard', composed],
  ['a key in each frame', quick],
  ['undo', undone],
  ['the app writes in capitals', changed, upper],
  ['the app writes in capitals, with a key in each frame', quicklyChanged, upper],
  ['the app cuts the text', cut, three],
  ['the app refuses letters', refused, digits],
]

/** Vue changes the value for these on its way to the app. */
function withModifiers(
  modelModifiers: Record<string, true>,
  work: (desk: Desk, value: Ref<unknown>) => Promise<void>,
): () => Promise<void> {
  return async () => {
    const value = ref<unknown>('')
    const desk = new Desk(Input, () => ({
      modelValue: value.value,
      modelModifiers,
      'onUpdate:modelValue': (next: unknown) => (value.value = next),
    }))
    try {
      await frames(2)
      desk.field.grab_focus()
      await frames(1)
      await work(desk, value)
      desk.field.release_focus()
      await frames(2)
      equal(desk.field.text, String(value.value), 'the field without the focus')
    } finally {
      desk.close()
    }
  }
}

const cases: readonly RuntimeCase[] = [
  ...[Input, Textarea, nodeOf('LineEdit'), nodeOf('TextEdit')].flatMap((component) =>
    all.map(
      ([name, work, answer]): RuntimeCase => [
        `${component.name}: ${name}`,
        withField(component, work, answer),
      ],
    ),
  ),
  [
    'Textarea: the caret and the view stay when the app changes the text',
    withField(
      Textarea,
      async (desk, text) => {
        const { field } = desk
        if (!(field instanceof TextEdit)) throw new Error('no TextEdit')
        for (let line = 0; line < 12; line++) await desk.type(...keysOf('a'), KEY_ENTER)
        await desk.type(...keysOf('b'))
        equal(text.value, `${'A\n'.repeat(12)}B`, 'the lines in capitals')
        const top = Number(field.scroll_vertical)
        equal(top > 0, true, 'the field has scrolled')
        await desk.type(...keysOf('c'))
        equal(Number(field.scroll_vertical), top, 'the view after another letter')
        equal(field.get_caret_line(), 12, 'the line of the caret')
        equal(field.get_caret_column(), 2, 'the column of the caret')
      },
      upper,
    ),
  ],
  [
    'Input: v-model.trim',
    withModifiers({ trim: true }, async (desk, value) => {
      await desk.type(...keysOf('ab'), KEY_SPACE)
      equal(value.value, 'ab', 'the text of the app')
      equal(desk.field.text, 'ab ', 'the text of the field')
      await desk.type(...keysOf('c'), KEY_BACKSPACE)
      equal(value.value, 'ab', 'the text of the app without the last word')
      equal(desk.field.text, 'ab ', 'the text of the field without the last word')
    }),
  ],
  [
    'Input: v-model.number',
    withModifiers({ number: true }, async (desk, value) => {
      await desk.type(...keysOf('1'), KEY_PERIOD)
      equal(value.value, 1, 'the number of an unfinished text')
      await desk.type(...keysOf('50'))
      equal(value.value, 1.5, 'the number')
      equal(desk.field.text, '1.50', 'the text of the field')
    }),
  ],
]

export default createSuite(() => cases)
