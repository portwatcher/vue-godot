import './browser'
import { document } from '../src/install'
import { Control, FileAccess, OS } from 'godot'
import { createCookieFile } from '../src/godot'
import { keepCookies } from '../src/index'

/** One start of an app: reads its cookies, writes some, and ends in the same frame. */
export default class CookieProof extends Control {
  _ready(): void {
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as { file: string; write: string[]; out: string }
    keepCookies(createCookieFile(job.file))
    const found = document.cookie
    for (const cookie of job.write) document.cookie = cookie
    const out = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)!
    out.store_string(JSON.stringify({ found }))
    out.close()
    this.get_tree().quit()
  }
}
