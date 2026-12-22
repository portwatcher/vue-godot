package org.vuegodot.android

import androidx.core.content.FileProvider

/** Lets the app that the user shares to read the shared files. */
class ShareFileProvider : FileProvider(R.xml.vuegodot_share_paths)
