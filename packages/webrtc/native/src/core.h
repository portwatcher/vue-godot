// C ABI of the Rust core. Keep in step with core/src/ffi.rs.
#pragma once

#include <cstddef>
#include <cstdint>

extern "C" {

struct VgwEvent {
	/// 0 for JSON, 1 for text and 2 for bytes of a data channel.
	uint32_t kind;
	uint32_t key;
	/// Stays valid until the next call with this connection.
	const uint8_t *data;
	size_t length;
};

struct VgwConnection;

VgwConnection *vgw_open();
bool vgw_command(VgwConnection *, const uint8_t *json, size_t length);
void vgw_send(VgwConnection *, uint32_t key, bool binary, const uint8_t *data, size_t length);
bool vgw_next(VgwConnection *, VgwEvent *);
void vgw_close(VgwConnection *);
void vgw_shutdown();
}
