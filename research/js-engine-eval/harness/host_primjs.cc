// PrimJS host: the QuickJS host compiled against PrimJS (QuickJS API under
// LEPUS_* names, tracing GC: C locals are rooted with a HandleScope).
#include "quickjs.h"
#include "gc/trace-gc.h"
#define HOST_PRIMJS 1
#define HOST_ENGINE_NAME "primjs"
#define HOST_SCOPE(ctx) HandleScope host_scope(ctx)
#define HOST_ROOT(pointer) host_scope.PushHandle((pointer), HANDLE_TYPE_LEPUS_VALUE)
#define HOST_ROOT_CSTRING(ctx, pointer) HandleScope cstring_scope(ctx, (void *)(pointer), HANDLE_TYPE_CSTRING)
#define JS_NewCFunctionData2(ctx, function, name, length, magic, data_length, data) \
	LEPUS_NewCFunctionData(ctx, function, length, magic, data_length, data)
#define JSClassDef LEPUSClassDef
#define JSClassID LEPUSClassID
#define JSContext LEPUSContext
#define JSMemoryUsage LEPUSMemoryUsage
#define JSRuntime LEPUSRuntime
#define JSValue LEPUSValue
#define JSValueConst LEPUSValueConst
#define JS_Call LEPUS_Call
#define JS_ComputeMemoryUsage LEPUS_ComputeMemoryUsage
#define JS_DupValue(ctx, value) (LEPUS_IsGCMode(ctx) ? (value) : LEPUS_DupValue(ctx, value))
#define JS_EVAL_TYPE_GLOBAL LEPUS_EVAL_TYPE_GLOBAL
#define JS_EXCEPTION LEPUS_EXCEPTION
#define JS_Eval LEPUS_Eval
#define JS_ExecutePendingJob LEPUS_ExecutePendingJob
#define JS_FreeCString(ctx, text) do { if (!LEPUS_IsGCMode(ctx)) LEPUS_FreeCString(ctx, text); } while (0)
#define JS_FreeValue(ctx, value) do { if (!LEPUS_IsGCMode(ctx)) LEPUS_FreeValue(ctx, value); } while (0)
#define JS_GetException LEPUS_GetException
#define JS_GetGlobalObject LEPUS_GetGlobalObject
#define JS_GetOpaque LEPUS_GetOpaque
#define JS_GetPropertyStr LEPUS_GetPropertyStr
#define JS_GetRuntime LEPUS_GetRuntime
#define JS_IsException LEPUS_IsException
#define JS_IsString LEPUS_IsString
#define JS_IsUndefined LEPUS_IsUndefined
#define JS_NewArray LEPUS_NewArray
#define JS_NewClass LEPUS_NewClass
#define JS_NewClassID LEPUS_NewClassID
#define JS_NewContext LEPUS_NewContext
#define JS_NewFloat64 LEPUS_NewFloat64
#define JS_NewInt32 LEPUS_NewInt32
#define JS_NewObject LEPUS_NewObject
#define JS_NewObjectProtoClass LEPUS_NewObjectProtoClass
#define JS_NewRuntime LEPUS_NewRuntime
#define JS_NewString LEPUS_NewString
#define JS_NewStringLen LEPUS_NewStringLen
#define JS_RunGC LEPUS_RunGC
#define JS_SetMaxStackSize LEPUS_SetMaxStackSize
#define JS_SetMemoryLimit LEPUS_SetMemoryLimit
#define JS_SetOpaque LEPUS_SetOpaque
#define JS_SetPropertyStr LEPUS_SetPropertyStr
#define JS_SetPropertyUint32 LEPUS_SetPropertyUint32
#define JS_ThrowInternalError LEPUS_ThrowInternalError
#define JS_ThrowTypeError LEPUS_ThrowTypeError
#define JS_ToCString LEPUS_ToCString
#define JS_ToCStringLen LEPUS_ToCStringLen
#define JS_ToFloat64 LEPUS_ToFloat64
#define JS_ToInt32 LEPUS_ToInt32
#define JS_UNDEFINED LEPUS_UNDEFINED
#include "host_qjs.c"
