#include "h264.h"

#include <algorithm>

namespace h264 {

void append(Bytes &data, const uint8_t *from, size_t size) {
	const uint8_t start[] = { 0, 0, 0, 1 };
	data.insert(data.end(), start, start + sizeof(start));
	data.insert(data.end(), from, from + size);
}

namespace {

enum NalType { NAL_SLICE = 1,
	NAL_KEY_SLICE = 5,
	NAL_SEQUENCE = 7,
	NAL_PICTURE = 8,
	NAL_DELIMITER = 9 };

/// What a stream can have of each, and how long one can be.
constexpr uint32_t MAX_SEQUENCES = 32;
constexpr uint32_t MAX_PICTURES = 256;
constexpr size_t MAX_SET = 4096;
/// Larger than any level allows, and small enough for all sums.
constexpr uint32_t MAX_BLOCKS = 1024;
constexpr uint32_t ANY_ASPECT = 255;

/// Reads the numbers of a NAL unit. After its end there are only ones, so each number ends.
class Numbers {
	const uint8_t *data;
	const uint8_t *end;
	uint32_t zeros = 0;
	uint32_t byte = 0;
	int left = 0;

public:
	/// `skip` is the number of bytes before the first number.
	Numbers(const uint8_t *data, size_t length, size_t skip) :
			data(data + std::min(skip, length)), end(data + length) {}

	bool bit() {
		if (left == 0) {
			// Two zeros and a 3 stand for the two zeros.
			if (data < end && zeros >= 2 && *data == 3) {
				data++;
				zeros = 0;
			}
			byte = data < end ? *data++ : 0xff;
			zeros = byte == 0 ? zeros + 1 : 0;
			left = 8;
		}
		return (byte >> --left) & 1;
	}

	uint32_t bits(int count) {
		uint32_t value = 0;
		while (count-- > 0) {
			value = value << 1 | uint32_t(bit());
		}
		return value;
	}

	/// Exp-Golomb.
	uint32_t next() {
		int count = 0;
		while (count < 32 && !bit()) {
			count++;
		}
		uint64_t value = 1;
		for (int index = 0; index < count; index++) {
			value = value << 1 | uint64_t(bit());
		}
		return uint32_t(value - 1);
	}

	/// The same with a sign: 1, -1, 2, -2 and so on. The largest one, 2^31, needs more than 32 bits.
	int64_t next_signed() {
		const int64_t value = next();
		return value % 2 ? value / 2 + 1 : -(value / 2);
	}
};

void skip_scaling_list(Numbers &numbers, int size) {
	int32_t last = 8, next = 8;
	for (int index = 0; index < size && next != 0; index++) {
		next = int32_t((last + numbers.next_signed()) & 255);
		last = next ? next : last;
	}
}

/// The place of the next start code, or the end.
size_t next_start(const uint8_t *data, size_t length, size_t from) {
	for (size_t at = from; at + 3 <= length; at++) {
		if (data[at] == 0 && data[at + 1] == 0 && data[at + 2] == 1) {
			return at;
		}
	}
	return length;
}

} // namespace

bool read_sequence(const Bytes &data, Sequence &sequence) {
	if (data.size() < 5) {
		return false;
	}
	const uint8_t profile = data[1];
	Numbers numbers(data.data(), data.size(), 4);
	numbers.next();
	uint32_t chroma = 1;
	for (const int high : { 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135 }) {
		if (profile != high) {
			continue;
		}
		chroma = numbers.next();
		if (chroma > 3 || (chroma == 3 && numbers.bit())) {
			return false;
		}
		numbers.next();
		numbers.next();
		numbers.bit();
		if (numbers.bit()) {
			for (int list = 0; list < (chroma == 3 ? 12 : 8); list++) {
				if (numbers.bit()) {
					skip_scaling_list(numbers, list < 6 ? 16 : 64);
				}
			}
		}
	}
	numbers.next();
	const uint32_t order = numbers.next();
	if (order == 0) {
		numbers.next();
	} else if (order == 1) {
		numbers.bit();
		numbers.next();
		numbers.next();
		const uint32_t count = numbers.next();
		if (count > 255) {
			return false;
		}
		for (uint32_t index = 0; index < count; index++) {
			numbers.next();
		}
	}
	numbers.next();
	numbers.bit();
	const uint32_t columns = numbers.next(), rows = numbers.next();
	if (columns >= MAX_BLOCKS || rows >= MAX_BLOCKS) {
		return false;
	}
	const uint32_t fields = numbers.bit() ? 1 : 2;
	if (fields == 2) {
		numbers.bit();
	}
	numbers.bit();
	sequence = {};
	sequence.width = (columns + 1) * 16;
	sequence.height = (rows + 1) * 16 * fields;
	if (numbers.bit()) {
		const uint64_t across = chroma == 1 || chroma == 2 ? 2 : 1, down = (chroma == 1 ? 2 : 1) * fields;
		uint64_t edges[4];
		for (uint64_t &edge : edges) {
			edge = numbers.next();
		}
		const uint64_t aside = (edges[0] + edges[1]) * across, above = (edges[2] + edges[3]) * down;
		if (aside >= sequence.width || above >= sequence.height) {
			return false;
		}
		sequence.width -= uint32_t(aside);
		sequence.height -= uint32_t(above);
	}
	if (!numbers.bit()) {
		return true;
	}
	if (numbers.bit() && numbers.bits(8) == ANY_ASPECT) {
		numbers.bits(32);
	}
	if (numbers.bit()) {
		numbers.bit();
	}
	if (numbers.bit()) {
		numbers.bits(3);
		sequence.is_full_range = numbers.bit();
		if (numbers.bit()) {
			numbers.bits(16);
			sequence.matrix = numbers.bits(8);
		}
	}
	return true;
}

bool Parameters::read(const uint8_t *data, size_t length, Unit &unit) {
	for (size_t at = next_start(data, length, 0); at < length;) {
		const size_t begin = at + 3;
		at = next_start(data, length, begin);
		size_t end = at;
		// The zero of a start code with four bytes.
		while (end > begin && data[end - 1] == 0) {
			end--;
		}
		if (end == begin) {
			continue;
		}
		const int type = data[begin] & 31;
		if (type == NAL_SEQUENCE || type == NAL_PICTURE) {
			// The profile and the level come before the number of a sequence.
			Numbers numbers(data + begin, end - begin, type == NAL_SEQUENCE ? 4 : 1);
			const uint32_t number = numbers.next();
			if (end - begin > MAX_SET || number >= (type == NAL_SEQUENCE ? MAX_SEQUENCES : MAX_PICTURES)) {
				return false;
			}
			if (type == NAL_SEQUENCE) {
				sequences[number].assign(data + begin, data + end);
			} else {
				pictures[number] = { numbers.next(), Bytes(data + begin, data + end) };
			}
		} else if (type != NAL_DELIMITER) {
			if (!unit.has_picture && (type == NAL_SLICE || type == NAL_KEY_SLICE)) {
				// After the place and the kind of the slice.
				Numbers numbers(data + begin, end - begin, 1);
				numbers.next();
				numbers.next();
				unit.picture = numbers.next();
				unit.has_picture = true;
			}
			unit.parts.push_back({ data + begin, end - begin });
		}
	}
	return true;
}

std::vector<Bytes> Parameters::get(uint32_t picture) const {
	const auto used = pictures.find(picture);
	if (used == pictures.end()) {
		return {};
	}
	const auto sequence = sequences.find(used->second.sequence);
	if (sequence == sequences.end()) {
		return {};
	}
	std::vector<Bytes> sets = { sequence->second };
	// The slices of one picture can use several, and later ones too.
	for (const auto &[number, set] : pictures) {
		if (set.sequence == used->second.sequence) {
			sets.push_back(set.data);
		}
	}
	return sets;
}

} // namespace h264
