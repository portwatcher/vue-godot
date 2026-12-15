// Native side shared by every engine host: a small object model with the
// shape of the runtime's Godot wrappers (opaque native pointer + finalizer,
// methods on a prototype, accessors that return new wrapped values), a
// monotonic clock and the process memory footprint.
#ifndef JS_ENGINE_EVAL_MODEL_H
#define JS_ENGINE_EVAL_MODEL_H

#include <mach/mach.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#ifdef __cplusplus
extern "C" {
#endif

enum { K_NODE = 1, K_XFORM = 2, K_BASIS = 3, K_VEC3 = 4, K_COUNT = 5 };

// Ids of the native functions. Every host registers the same list under the
// same names (see H_FUNCTIONS) and dispatches on the id.
#define H_FUNCTIONS(X) \
	X(now) X(print) X(add) X(strLen) X(strEcho) X(makeNode) X(callN) \
	X(footprint) X(gc) X(live) X(heap) X(evalFile) \
	X(nodeAddChild) X(nodeGetPose) X(nodeGetName) X(nodeGetX) X(nodeSetX) \
	X(nodeTransform) X(xformOrigin) X(xformBasis) \
	X(basisX) X(basisY) X(basisZ) X(vecX) X(vecY) X(vecZ) \
	H_TREE_FUNCTIONS(X)

// Native scene tree for the native-backed Vue stub. Every one takes
// (number id, number|string a, number b) and returns a number; hosts convert
// once and call h_tree_call().
#define H_TREE_FUNCTIONS(X) \
	X(tNew) X(tAdd) X(tRemove) X(tMove) X(tParent) X(tIndex) X(tCount) \
	X(tChild) X(tFree) X(tSetText) X(tProp) X(tHasMethod) X(tSleep)

#define H_ENUM(name) F_##name,
enum { H_FUNCTIONS(H_ENUM) F_COUNT };
#undef H_ENUM

#define H_NAME(name) #name,
static const char *const h_function_names[] = { H_FUNCTIONS(H_NAME) };
#undef H_NAME

static const char *const h_proto_names[K_COUNT] = { "", "protoNode", "protoXform", "protoBasis", "protoVec3" };

typedef struct HObj {
	int kind;
	int children;
	double v[12]; // node: v[0]=x; xform: basis 0..8, origin 9..11; basis: 0..8; vec3: 0..2
} HObj;

static long h_live_count = 0;

static inline HObj *h_new(int kind) {
	HObj *object = (HObj *)calloc(1, sizeof(HObj));
	object->kind = kind;
	h_live_count++;
	return object;
}

static inline void h_free(HObj *object) {
	h_live_count--;
	free(object);
}

static inline HObj *h_identity_xform(void) {
	HObj *xform = h_new(K_XFORM);
	xform->v[0] = xform->v[4] = xform->v[8] = 1.0;
	return xform;
}

// Pose of one bone: moves with node.x, so every update gets new numbers.
static inline HObj *h_node_pose(const HObj *node, int bone) {
	HObj *xform = h_identity_xform();
	double phase = node->v[0] * 0.05 + bone * 0.37;
	xform->v[9] = sin(phase) * 0.25 + (bone % 5) * 0.04;
	xform->v[10] = bone * 0.035;
	xform->v[11] = cos(phase) * 0.1;
	return xform;
}

static inline HObj *h_node_transform(const HObj *node) {
	HObj *xform = h_identity_xform();
	xform->v[9] = 0.1;
	xform->v[10] = -0.9;
	(void)node;
	return xform;
}

static inline HObj *h_xform_origin(const HObj *xform) {
	HObj *vec = h_new(K_VEC3);
	memcpy(vec->v, xform->v + 9, 3 * sizeof(double));
	return vec;
}

static inline HObj *h_xform_basis(const HObj *xform) {
	HObj *basis = h_new(K_BASIS);
	memcpy(basis->v, xform->v, 9 * sizeof(double));
	return basis;
}

static inline HObj *h_basis_axis(const HObj *basis, int axis) {
	HObj *vec = h_new(K_VEC3);
	memcpy(vec->v, basis->v + axis * 3, 3 * sizeof(double));
	return vec;
}

static inline double h_now_ms(void) {
	return (double)clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e6;
}

static inline double h_footprint_bytes(void) {
	task_vm_info_data_t info;
	mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
	if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) != KERN_SUCCESS) {
		return -1.0;
	}
	return (double)info.phys_footprint;
}

// Reads a whole file; the caller frees the buffer.
static inline char *h_read_file(const char *path, size_t *length) {
	FILE *file = fopen(path, "rb");
	if (!file) {
		fprintf(stderr, "cannot open %s\n", path);
		exit(2);
	}
	fseek(file, 0, SEEK_END);
	long size = ftell(file);
	fseek(file, 0, SEEK_SET);
	char *buffer = (char *)malloc((size_t)size + 1);
	if (fread(buffer, 1, (size_t)size, file) != (size_t)size) {
		fprintf(stderr, "cannot read %s\n", path);
		exit(2);
	}
	buffer[size] = 0;
	fclose(file);
	*length = (size_t)size;
	return buffer;
}

typedef struct HTreeNode {
	int parent;
	int count;
	int capacity;
	int *children;
	char *text;
	double props[4];
	char freed;
} HTreeNode;

static HTreeNode *h_tree = NULL;
static int h_tree_length = 0;
static int h_tree_capacity = 0;

static inline int h_tree_find(const HTreeNode *parent, int child) {
	for (int index = 0; index < parent->count; index++) {
		if (parent->children[index] == child) {
			return index;
		}
	}
	return -1;
}

static inline void h_tree_insert(HTreeNode *parent, int child, int at) {
	if (parent->count == parent->capacity) {
		parent->capacity = parent->capacity ? parent->capacity * 2 : 4;
		parent->children = (int *)realloc(parent->children, (size_t)parent->capacity * sizeof(int));
	}
	if (at < 0 || at > parent->count) {
		at = parent->count;
	}
	memmove(parent->children + at + 1, parent->children + at, (size_t)(parent->count - at) * sizeof(int));
	parent->children[at] = child;
	parent->count++;
}

static inline void h_tree_erase(HTreeNode *parent, int at) {
	memmove(parent->children + at, parent->children + at + 1, (size_t)(parent->count - at - 1) * sizeof(int));
	parent->count--;
}

static inline void h_tree_free(int id) {
	HTreeNode *node = &h_tree[id];
	node->freed = 1;
	for (int index = 0; index < node->count; index++) {
		h_tree_free(node->children[index]);
	}
	free(node->text);
	node->text = NULL;
}

// Property keys are interned like StringNames: a hash of the UTF-8 bytes.
static inline int h_prop_slot(const char *key, size_t length) {
	unsigned hash = 2166136261u;
	for (size_t index = 0; index < length; index++) {
		hash = (hash ^ (unsigned char)key[index]) * 16777619u;
	}
	return (int)(hash & 3u);
}

static inline double h_tree_call(int function, double id_number, double a, const char *text, size_t text_length, double b) {
	int id = (int)id_number;
	switch (function) {
		case F_tNew: {
			if (h_tree_length == h_tree_capacity) {
				h_tree_capacity = h_tree_capacity ? h_tree_capacity * 2 : 1024;
				h_tree = (HTreeNode *)realloc(h_tree, (size_t)h_tree_capacity * sizeof(HTreeNode));
			}
			memset(&h_tree[h_tree_length], 0, sizeof(HTreeNode));
			h_tree[h_tree_length].parent = -1;
			return h_tree_length++;
		}
		case F_tAdd: {
			int child = (int)a;
			h_tree[child].parent = id;
			h_tree_insert(&h_tree[id], child, -1);
			return 0;
		}
		case F_tRemove: {
			int child = (int)a;
			int at = h_tree_find(&h_tree[id], child);
			if (at >= 0) {
				h_tree_erase(&h_tree[id], at);
				h_tree[child].parent = -1;
			}
			return 0;
		}
		case F_tMove: {
			int child = (int)a;
			int at = h_tree_find(&h_tree[id], child);
			if (at >= 0) {
				h_tree_erase(&h_tree[id], at);
				h_tree_insert(&h_tree[id], child, (int)b);
			}
			return 0;
		}
		case F_tParent:
			return h_tree[id].parent;
		case F_tIndex: {
			int parent = h_tree[id].parent;
			return parent < 0 ? -1 : h_tree_find(&h_tree[parent], id);
		}
		case F_tCount:
			return h_tree[id].count;
		case F_tChild: {
			int at = (int)a;
			return at >= 0 && at < h_tree[id].count ? h_tree[id].children[at] : -1;
		}
		case F_tFree:
			h_tree_free(id);
			return 0;
		case F_tSetText: {
			// Copy, as the runtime converts to a Godot String.
			free(h_tree[id].text);
			h_tree[id].text = (char *)malloc(text_length + 1);
			memcpy(h_tree[id].text, text ? text : "", text_length);
			h_tree[id].text[text_length] = 0;
			return (double)text_length;
		}
		case F_tProp: {
			int slot = h_prop_slot(text, text_length);
			if (b == b) { // not NaN: a write
				h_tree[id].props[slot] = b;
			}
			return h_tree[id].props[slot];
		}
		case F_tHasMethod:
			return text_length > 0 ? 1 : 0;
		case F_tSleep: // tSleep(ms): lets the allocator return free pages
			usleep((useconds_t)(id_number * 1000));
			return 0;
	}
	return -1;
}

static inline int h_is_tree_function(int id) {
	return id >= F_tNew && id <= F_tSleep;
}

#ifdef __cplusplus
}
#endif

#endif
