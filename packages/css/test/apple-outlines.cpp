// Runs `native/src/apple_outlines.h` without Godot, for apple-outlines.test.mjs. Needs macOS.
//
//   apple-outlines <family> <weight> <PostScript name of the system's cut> <folder>
//
// Writes the font, draws letters with it and with the font of the system, and compares the pixels.
#include "../native/src/apple_outlines.h"
#include "../native/src/core_foundation.h"

#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>

using core_foundation::Owned;

static const int SIDE = 64;

static std::vector<uint8_t> draw(CTFontRef font, CGGlyph glyph) {
	std::vector<uint8_t> pixels(SIDE * SIDE);
	const Owned<CGContextRef> context(CGBitmapContextCreate(pixels.data(), SIDE, SIDE, 8, SIDE, nullptr, kCGImageAlphaOnly));
	const CGPoint place = { 6, 14 };
	CTFontDrawGlyphs(font, &glyph, &place, 1, context.get());
	return pixels;
}

int main(int count, char **words) {
	if (count != 5) {
		return 2;
	}
	const std::vector<uint8_t> file = apple_outlines::truetype(words[1], std::atoi(words[2]), words[4]);
	const Owned<CFDataRef> data(CFDataCreate(nullptr, file.data(), CFIndex(file.size())));
	const Owned<CTFontDescriptorRef> descriptor(file.empty() ? nullptr : CTFontManagerCreateFontDescriptorFromData(data.get()));
	if (!descriptor.get()) {
		std::printf("{\"size\":%zu,\"letters\":0}\n", file.size());
		return 0;
	}
	const Owned<CFStringRef> name = core_foundation::text_of(std::string(words[3]));
	const Owned<CTFontRef> system(CTFontCreateWithName(name.get(), 48, nullptr));
	const Owned<CTFontRef> written(CTFontCreateWithFontDescriptor(descriptor.get(), 48, nullptr));
	int letters = 0, missing = 0;
	double difference = 0, advance = 0;
	uint32_t worst = 0;
	// Every tenth character of Unicode that has a meaning.
	for (uint32_t letter = 0x21; letter < 0x33500; letter += 10) {
		if (letter >= 0xD800 && letter < 0xE000) {
			continue;
		}
		UniChar text[2] = { UniChar(letter) };
		const int units = CFStringGetSurrogatePairForLongCharacter(letter, text) ? 2 : 1;
		CGGlyph theirs[2] = {}, ours[2] = {};
		text[0] = units == 1 ? UniChar(letter) : text[0];
		if (!CTFontGetGlyphsForCharacters(system.get(), text, theirs, units)) {
			continue;
		}
		letters++;
		if (!CTFontGetGlyphsForCharacters(written.get(), text, ours, units)) {
			missing++;
			continue;
		}
		const double wide = CTFontGetAdvancesForGlyphs(system.get(), kCTFontOrientationHorizontal, theirs, nullptr, 1);
		advance = std::max(advance, std::fabs(wide - CTFontGetAdvancesForGlyphs(written.get(), kCTFontOrientationHorizontal, ours, nullptr, 1)));
		const std::vector<uint8_t> one = draw(system.get(), theirs[0]), other = draw(written.get(), ours[0]);
		// Twenty pixels more, or the edge of a single dot counts too much.
		double wrong = 0, ink = 20 * 255;
		for (size_t i = 0; i < one.size(); i++) {
			wrong += std::abs(one[i] - other[i]);
			ink += one[i];
		}
		if (wrong / ink > difference) {
			difference = wrong / ink;
			worst = letter;
		}
	}
	std::printf("{\"size\":%zu,\"letters\":%d,\"missing\":%d,\"difference\":%.4f,\"worst\":%u,\"advance\":%.4f}\n", file.size(), letters, missing, difference, worst, advance);
}
