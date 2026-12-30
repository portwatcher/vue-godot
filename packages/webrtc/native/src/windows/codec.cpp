// The H.264 decoder of Media Foundation, which every Windows but the editions "N" has. Its libraries are opened at run time:
// without them a call has sound and no picture.
#include "../stepwise/codec.h"

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <mfapi.h>
#include <mferror.h>
#include <mftransform.h>
#include <wmcodecdsp.h>
#include <wrl/client.h>

#include <cstring>

namespace {

using Microsoft::WRL::ComPtr;

struct MediaFoundation {
	decltype(&::MFStartup) MFStartup = nullptr;
	decltype(&::MFCreateMediaType) MFCreateMediaType = nullptr;
	decltype(&::MFCreateSample) MFCreateSample = nullptr;
	decltype(&::MFCreateMemoryBuffer) MFCreateMemoryBuffer = nullptr;
	bool is_there = false;

	MediaFoundation() {
		const HMODULE library = LoadLibraryExW(L"mfplat.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
		const auto find = [library](auto &function, const char *name) {
			function = reinterpret_cast<std::remove_reference_t<decltype(function)>>(reinterpret_cast<void *>(GetProcAddress(library, name)));
			return function != nullptr;
		};
		is_there = library && find(MFStartup, "MFStartup") && find(MFCreateMediaType, "MFCreateMediaType") && find(MFCreateSample, "MFCreateSample") &&
				find(MFCreateMemoryBuffer, "MFCreateMemoryBuffer") && SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE));
	}
};

/// It stays until the app ends: Windows then takes it back.
const MediaFoundation &foundation() {
	static const MediaFoundation loaded;
	return loaded;
}

/// A thread of the core has to say that it uses COM. One that already did stays as it is.
struct ComThread {
	bool is_ours = SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
	~ComThread() {
		if (is_ours) {
			CoUninitialize();
		}
	}
};

/// 100 ns, the unit of Media Foundation, for each tick of 90 kHz, and exactly back.
LONGLONG to_time(int64_t ticks) {
	return ticks * 1000 / 9;
}
int64_t to_ticks(LONGLONG time) {
	return (time * 9 + (time < 0 ? -500 : 500)) / 1000;
}

class MediaFoundationCodec : public Codec {
	// First, so that it goes last.
	ComThread com;
	const MediaFoundation &mf = foundation();
	const h264::Sequence sequence;
	ComPtr<IMFTransform> transform;
	/// Of the memory of a picture. It can be larger than the picture, to the right and below.
	UINT32 row = 0, rows = 0;

	bool choose_output() {
		for (DWORD index = 0;; index++) {
			ComPtr<IMFMediaType> type;
			GUID format{};
			if (FAILED(transform->GetOutputAvailableType(0, index, &type))) {
				return false;
			}
			if (FAILED(type->GetGUID(MF_MT_SUBTYPE, &format)) || format != MFVideoFormat_NV12) {
				continue;
			}
			UINT32 stride = 0;
			if (FAILED(MFGetAttributeSize(type.Get(), MF_MT_FRAME_SIZE, &row, &rows)) || FAILED(transform->SetOutputType(0, type.Get(), 0))) {
				return false;
			}
			if (SUCCEEDED(type->GetUINT32(MF_MT_DEFAULT_STRIDE, &stride)) && INT32(stride) > 0) {
				row = stride;
			}
			return true;
		}
	}

	/// All pictures that are ready. False when the codec cannot go on.
	bool take_all(const Take &take) {
		while (true) {
			MFT_OUTPUT_STREAM_INFO info{};
			if (FAILED(transform->GetOutputStreamInfo(0, &info))) {
				return false;
			}
			ComPtr<IMFSample> sample;
			ComPtr<IMFMediaBuffer> buffer;
			if (FAILED(mf.MFCreateSample(&sample)) || FAILED(mf.MFCreateMemoryBuffer(info.cbSize, &buffer)) || FAILED(sample->AddBuffer(buffer.Get()))) {
				return false;
			}
			MFT_OUTPUT_DATA_BUFFER output{};
			output.pSample = sample.Get();
			DWORD status = 0;
			const HRESULT result = transform->ProcessOutput(0, 1, &output, &status);
			if (output.pEvents) {
				output.pEvents->Release();
			}
			if (result == MF_E_TRANSFORM_NEED_MORE_INPUT) {
				return true;
			}
			if (result == MF_E_TRANSFORM_STREAM_CHANGE) {
				if (!choose_output()) {
					return false;
				}
				continue;
			}
			LONGLONG time = 0;
			BYTE *data = nullptr;
			DWORD size = 0;
			if (FAILED(result) || FAILED(sample->GetSampleTime(&time)) || FAILED(buffer->Lock(&data, nullptr, &size))) {
				return false;
			}
			const bool fits = sequence.width <= row && sequence.height <= rows && size >= size_t(row) * rows * 3 / 2;
			if (fits) {
				const uint8_t *colors = data + size_t(row) * rows;
				const int32_t stride = int32_t(row);
				take({ { data, stride, 1 }, { colors, stride, 2 }, { colors + 1, stride, 2 }, sequence.width, sequence.height, to_ticks(time) });
			}
			buffer->Unlock();
			if (!fits) {
				return false;
			}
		}
	}

public:
	explicit MediaFoundationCodec(const h264::Sequence &sequence) :
			sequence(sequence) {}

	bool open() {
		ComPtr<IMFAttributes> attributes;
		ComPtr<IMFMediaType> input;
		if (FAILED(CoCreateInstance(CLSID_CMSH264DecoderMFT, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&transform)))) {
			return false;
		}
		// Without this it keeps several pictures.
		if (SUCCEEDED(transform->GetAttributes(&attributes))) {
			attributes->SetUINT32(MF_LOW_LATENCY, TRUE);
		}
		return SUCCEEDED(mf.MFCreateMediaType(&input)) && SUCCEEDED(input->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video)) &&
				SUCCEEDED(input->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264)) &&
				SUCCEEDED(MFSetAttributeSize(input.Get(), MF_MT_FRAME_SIZE, sequence.width, sequence.height)) &&
				SUCCEEDED(input->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_MixedInterlaceOrProgressive)) &&
				SUCCEEDED(transform->SetInputType(0, input.Get(), 0)) && choose_output() &&
				SUCCEEDED(transform->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)) &&
				SUCCEEDED(transform->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0));
	}

	bool decode(const h264::Bytes &unit, int64_t ticks, const Take &take) override {
		ComPtr<IMFSample> sample;
		ComPtr<IMFMediaBuffer> buffer;
		BYTE *data = nullptr;
		if (FAILED(mf.MFCreateSample(&sample)) || FAILED(mf.MFCreateMemoryBuffer(DWORD(unit.size()), &buffer)) || FAILED(buffer->Lock(&data, nullptr, nullptr))) {
			return false;
		}
		std::memcpy(data, unit.data(), unit.size());
		buffer->Unlock();
		return SUCCEEDED(buffer->SetCurrentLength(DWORD(unit.size()))) && SUCCEEDED(sample->AddBuffer(buffer.Get())) &&
				SUCCEEDED(sample->SetSampleTime(to_time(ticks))) && SUCCEEDED(transform->ProcessInput(0, sample.Get(), 0)) && take_all(take);
	}

	void finish(const Take &take) override {
		if (SUCCEEDED(transform->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0))) {
			take_all(take);
		}
	}
};

} // namespace

bool has_codec() {
	return foundation().is_there;
}

std::unique_ptr<Codec> open_codec(const h264::Sequence &sequence) {
	auto codec = std::make_unique<MediaFoundationCodec>(sequence);
	return codec->open() ? std::move(codec) : nullptr;
}
