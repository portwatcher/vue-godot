// ---------------------------------------------------------------------------
// FormData polyfill for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { GodotBlob } from './blob.js'
import { createDOMException } from './dom-exception.js'
import { GodotTextEncoder } from './encoding.js'
import { GodotFile } from './file.js'
import { concatBytes } from './utf8.js'

export type GodotFormDataEntryValue = string | GodotFile

type FormDataEntry = [string, GodotFormDataEntryValue]

let nextBoundaryId = 1

function createBoundary(): string {
  return `----vue-godot-formdata-${Date.now().toString(36)}-${nextBoundaryId++}`
}

function escapeMultipartValue(value: string): string {
  return value.replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22')
}

async function fileToBytes(file: GodotFile): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer())
}

function toFormDataFile(
  value: GodotBlob,
  filename: string | undefined,
): GodotFile {
  if (value instanceof GodotFile && filename === undefined) {
    return value
  }

  const name = filename ?? (value instanceof GodotFile ? value.name : 'blob')
  const lastModified =
    value instanceof GodotFile ? value.lastModified : Date.now()

  return new GodotFile([value], name, {
    type: value.type,
    lastModified,
  })
}

/** The part of a DOM form control that `new FormData(form)` reads. */
export interface GodotFormControlLike {
  readonly localName: string
  readonly type: string
  readonly name: string
  readonly value: string
  readonly checked?: boolean
  readonly form?: unknown
  readonly files?: Iterable<GodotFile> | null
  readonly selectedOptions?: Iterable<{ value: string; disabled: boolean }>
  getAttribute(name: string): string | null
  matches(selector: string): boolean
  closest(selector: string): unknown
}

/** The part of an `HTMLFormElement` that `new FormData(form)` reads. */
export interface GodotFormLike {
  readonly localName: string
  readonly elements: Iterable<GodotFormControlLike>
}

const isSubmitButton = ({ localName, type }: GodotFormControlLike): boolean =>
  (localName === 'button' || localName === 'input') &&
  (type === 'submit' || type === 'image')

/** The names and values that a form submits, in the order of the document. */
function* readForm(
  form: GodotFormLike,
  submitter: GodotFormControlLike | null,
): Generator<[string, string | GodotFile]> {
  for (const control of form.elements) {
    const { localName, type, name } = control
    if (!['input', 'button', 'select', 'textarea'].includes(localName)) continue
    const isButton =
      localName === 'button' ||
      ['submit', 'image', 'reset', 'button'].includes(type)
    if (isButton && control !== submitter) continue
    const isBox =
      localName === 'input' && (type === 'checkbox' || type === 'radio')
    if (isBox && !control.checked) continue
    if (control.matches(':disabled') || control.closest('datalist')) continue
    if (!name) continue

    if (localName === 'select') {
      for (const option of control.selectedOptions ?? []) {
        if (!option.disabled) yield [name, option.value]
      }
    } else if (isBox) {
      yield [name, control.getAttribute('value') ?? 'on']
    } else if (localName === 'input' && type === 'file') {
      const files = [...(control.files ?? [])]
      if (files.length === 0) {
        files.push(new GodotFile([], '', { type: 'application/octet-stream' }))
      }
      for (const file of files) yield [name, file]
    } else {
      yield [name, control.value]
    }
  }
}

/**
 * Ordered `FormData` implementation with duplicate-key support.
 *
 * This stores string values and file parts, and can serialize itself as
 * `multipart/form-data` for `fetch()`.
 */
export class GodotFormData implements Iterable<FormDataEntry> {
  private _entries: FormDataEntry[] = []
  private _boundary: string | null = null

  /** With a DOM form: the values that the form submits. */
  constructor(
    form?: GodotFormLike,
    submitter: GodotFormControlLike | null = null,
  ) {
    if (form === undefined) return
    if (form?.localName !== 'form') {
      throw new TypeError('FormData needs a form element.')
    }
    if (submitter && !isSubmitButton(submitter)) {
      throw new TypeError(
        'The submitter of a FormData must be a submit button.',
      )
    }
    if (submitter && submitter.form !== form) {
      throw createDOMException(
        'The submitter does not belong to the form.',
        'NotFoundError',
      )
    }
    for (const [name, value] of readForm(form, submitter)) {
      this.append(name, value)
    }
  }

  append(name: string, value: string | GodotBlob, filename?: string): void {
    this._entries.push([String(name), this._normalizeValue(value, filename)])
  }

  delete(name: string): void {
    const key = String(name)
    this._entries = this._entries.filter(([entryKey]) => entryKey !== key)
  }

  get(name: string): GodotFormDataEntryValue | null {
    const key = String(name)
    const match = this._entries.find(([entryKey]) => entryKey === key)
    return match ? match[1] : null
  }

  getAll(name: string): GodotFormDataEntryValue[] {
    const key = String(name)
    return this._entries
      .filter(([entryKey]) => entryKey === key)
      .map(([, value]) => value)
  }

  has(name: string): boolean {
    const key = String(name)
    return this._entries.some(([entryKey]) => entryKey === key)
  }

  set(name: string, value: string | GodotBlob, filename?: string): void {
    const key = String(name)
    const nextValue = this._normalizeValue(value, filename)
    const nextEntries: FormDataEntry[] = []
    let replaced = false

    for (const [entryKey, entryValue] of this._entries) {
      if (entryKey !== key) {
        nextEntries.push([entryKey, entryValue])
      } else if (!replaced) {
        nextEntries.push([key, nextValue])
        replaced = true
      }
    }

    if (!replaced) {
      nextEntries.push([key, nextValue])
    }

    this._entries = nextEntries
  }

  forEach(
    callback: (
      value: GodotFormDataEntryValue,
      name: string,
      formData: GodotFormData,
    ) => void,
  ): void {
    for (const [name, value] of this._entries) {
      callback(value, name, this)
    }
  }

  keys(): IterableIterator<string> {
    return this._entries.map(([key]) => key)[Symbol.iterator]()
  }

  values(): IterableIterator<GodotFormDataEntryValue> {
    return this._entries.map(([, value]) => value)[Symbol.iterator]()
  }

  entries(): IterableIterator<FormDataEntry> {
    return this._entries
      .map(([key, value]) => [key, value] as FormDataEntry)
      [Symbol.iterator]()
  }

  get [Symbol.toStringTag](): string {
    return 'FormData'
  }

  clone(): GodotFormData {
    const clone = new GodotFormData()
    clone._entries = this._entries.map(([key, value]) => [key, value])
    clone._boundary = this._boundary
    return clone
  }

  [Symbol.iterator](): IterableIterator<FormDataEntry> {
    return this.entries()
  }

  /** @internal */
  _getMultipartContentType(): string {
    return `multipart/form-data; boundary=${this._getBoundary()}`
  }

  /** @internal */
  async _toMultipartArrayBuffer(): Promise<ArrayBuffer> {
    const encoder = new GodotTextEncoder()
    const boundary = this._getBoundary()
    const chunks: Uint8Array[] = []

    for (const [name, value] of this._entries) {
      if (typeof value === 'string') {
        chunks.push(
          encoder.encode(
            `--${boundary}\r\n` +
              `Content-Disposition: form-data; name="${escapeMultipartValue(
                name,
              )}"\r\n\r\n` +
              `${value}\r\n`,
          ),
        )
        continue
      }

      chunks.push(
        encoder.encode(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${escapeMultipartValue(
              name,
            )}"; filename="${escapeMultipartValue(value.name)}"\r\n` +
            `Content-Type: ${value.type || 'application/octet-stream'}\r\n\r\n`,
        ),
      )
      chunks.push(await fileToBytes(value))
      chunks.push(encoder.encode('\r\n'))
    }

    chunks.push(encoder.encode(`--${boundary}--\r\n`))
    return concatBytes(chunks)
  }

  private _getBoundary(): string {
    if (this._boundary === null) {
      this._boundary = createBoundary()
    }
    return this._boundary
  }

  private _normalizeValue(
    value: string | GodotBlob,
    filename: string | undefined,
  ): GodotFormDataEntryValue {
    return value instanceof GodotBlob
      ? toFormDataFile(value, filename)
      : String(value)
  }
}
