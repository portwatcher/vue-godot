import './global.js'

export { A } from './components/A.js'
export { ActivityIndicator } from './components/ActivityIndicator.js'
export type { ActivityIndicatorFillMode } from './components/ActivityIndicator.js'
export { Audio } from './components/Audio.js'
export { Button } from './components/Button.js'
export { CameraView } from './components/CameraView.js'
export { Canvas } from './components/Canvas.js'
export { Dialog } from './components/Dialog.js'
export { Div } from './components/Div.js'
export { Form } from './components/Form.js'
export { Img } from './components/Img.js'
export { Input } from './components/Input.js'
export { KeyboardAvoidingView } from './components/KeyboardAvoidingView.js'
export type { KeyboardAvoidingBehavior } from './utils/keyboardAvoiding.js'
export { Label } from './components/Label.js'
export { Modal } from './components/Modal.js'
export { Option, Select } from './components/Select.js'
export { Overlay } from './components/Overlay.js'
export { Pressable } from './components/Pressable.js'
export type { PressableState } from './components/Pressable.js'
export { Progress } from './components/Progress.js'
export type { ProgressFillMode } from './components/Progress.js'
export { SafeAreaView } from './components/SafeAreaView.js'
export type { SafeAreaEdge, SafeAreaInsets } from './utils/safeArea.js'
export { Screen } from './components/Screen.js'
export { Screen3D } from './components/Screen3D.js'
export { ScreenStack } from './components/ScreenStack.js'
export type {
  ScreenRoute,
  ScreenStackSlotProps,
} from './components/ScreenStack.js'
export { ScrollView } from './components/ScrollView.js'
export type { ScrollViewScrollbarMode } from './components/ScrollView.js'
export { Span } from './components/Span.js'
export { Svg } from './components/Svg.js'
export { Switch } from './components/Switch.js'
export { Textarea } from './components/Textarea.js'
export { Video } from './components/Video.js'
export { VirtualList } from './components/VirtualList.js'
export type {
  VirtualListItemSlotProps,
  VirtualListKeyExtractor,
} from './components/VirtualList.js'
export { htmlPlugin, htmlTags } from './plugin.js'
export { classifySource, resolveAssetPath } from './utils/assetResolver.js'
export type { SourceKind } from './utils/assetResolver.js'
export {
  createAudioStreamFromBuffer,
  fetchRemoteAudioStream,
  loadAudioStream,
} from './utils/audioStreamLoader.js'
export {
  captureCameraImage,
  captureCameraTextureImage,
  createCameraTexture,
  deactivateCameraTexture,
  listCameraFeeds,
  onCameraFeedsUpdated,
  resolveCameraFeedId,
} from './utils/camera.js'
export type {
  CameraFeedInfo,
  CameraFeedPosition,
  CameraTextureOptions,
} from './utils/camera.js'
export { parseHexColor } from './utils/colorParser.js'
export { parseDataUri } from './utils/dataUri.js'
export type { DataUriParts } from './utils/dataUri.js'
export { getHtmlFontScale, setHtmlFontScale } from './utils/fontScale.js'
export {
  parseFontFamilyList,
  registerFontFamily,
  unregisterFontFamily,
} from './utils/fontLoader.js'
export {
  registerStyleKeyframes,
  unregisterStyleKeyframes,
} from './utils/styleTransition.js'
export type {
  StyleKeyframe,
  StyleKeyframeStyle,
} from './utils/styleTransition.js'
export {
  createStreamFromBuffer,
  fetchRemoteStream,
  loadStream,
} from './utils/streamLoader.js'
export { normalizeHtmlStyle, parseHtmlStyle } from './utils/styleMapping.js'
export type { HtmlStyle, HtmlStyleInput } from './utils/styleMapping.js'
export {
  clearHtmlCssWarningsForTests,
  createHtmlStyleContext,
  createHtmlStyleSheet,
  createHtmlTheme,
  defineHtmlTheme,
  clearRegisteredHtmlStyleSheetsForTests,
  normalizeHtmlClassList,
  readHtmlViewportSize,
  registerHtmlStyleSheet,
  refreshHtmlStyleContextViewport,
  resolveHtmlComponentStyle,
  useHtmlStyleContext,
} from './utils/styleResolver.js'
export type {
  HtmlColorScheme,
  HtmlComponentState,
  HtmlComponentStateName,
  HtmlComponentStateStyles,
  HtmlComponentTheme,
  HtmlComponentThemeDefinition,
  HtmlDefaultStylePreset,
  HtmlPluginOptions,
  HtmlStyleContext,
  HtmlStyleMediaCondition,
  HtmlStyleSheet,
  HtmlStyleSheetOptions,
  HtmlStyleViewport,
  HtmlTheme,
  HtmlThemeDefinition,
  HtmlThemeTokenPrimitive,
  HtmlThemeTokens,
  HtmlViewportOrientation,
  HtmlViewportSize,
  ResolvedHtmlComponentStyle,
  ResolveHtmlComponentStyleOptions,
} from './utils/styleResolver.js'
export {
  computeBoundedDimensions,
  computeCoverCropPlan,
  configureRemoteTextureConcurrency,
  createTextureFromBuffer,
  DEFAULT_MAX_CONCURRENT_REMOTE_LOADS,
  fetchRemoteTexture,
  loadTexture,
  loadTextureFromBinary,
  type CoverCropPlan,
  type RemoteTextureFit,
  type RemoteTextureOptions,
} from './utils/textureLoader.js'
export type { HtmlImageErrorEvent } from './components/Img.js'
export {
  clearRemoteTextureCache,
  configureRemoteTextureCache,
  DEFAULT_REMOTE_TEXTURE_CACHE_LIMITS,
  getRemoteTextureCacheStats,
  type RemoteTextureCacheOptions,
  type RemoteTextureCacheStats,
} from './utils/remoteTextureCache.js'
export {
  resolveVirtualListRange,
  type VirtualListRange,
  type VirtualListRangeInput,
} from './utils/virtualList.js'
