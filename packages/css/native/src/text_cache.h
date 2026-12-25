#pragma once

#include <cstdint>
#include <list>
#include <memory>
#include <string>
#include <unordered_map>

namespace godot {

/// Texts that are shaped already. The same text with the same look is there once, however many elements show it, and it
/// stays for a while after the last one: a long list shows the same labels again and again, and its items on the way back.
///
/// `T` has a `size_t bytes() const`. Only texts that nobody shows count for the limit, the others are needed anyway.
template <typename T>
class TextCache {
public:
	struct Entry {
		T value;
		uint32_t users = 0;
		/// The key in the map, or null for a text that is not from now: see `clear`.
		const std::string *key = nullptr;
		size_t idle_bytes = 0;
		typename std::list<Entry *>::iterator place;

		template <typename... Args>
		explicit Entry(Args &&...args) :
				value(std::forward<Args>(args)...) {}
	};
	using Use = std::shared_ptr<Entry>;

	explicit TextCache(size_t limit) :
			limit(limit) {}

	/// A known text, or nothing. Give it back with `release`.
	Use find(const std::string &key) {
		const auto found = entries.find(key);
		if (found == entries.end()) {
			return nullptr;
		}
		const Use &entry = found->second;
		if (entry->users++ == 0) {
			forget_idle(*entry);
		}
		return entry;
	}
	/// A new text for a key that `find` does not know.
	template <typename... Args>
	Use add(std::string key, Args &&...args) {
		Use entry = std::make_shared<Entry>(std::forward<Args>(args)...);
		const auto place = entries.emplace(std::move(key), entry).first;
		entry->key = &place->first;
		entry->users = 1;
		return entry;
	}
	void release(const Use &entry) {
		if (--entry->users > 0 || entry->key == nullptr) {
			return;
		}
		entry->idle_bytes = entry->value.bytes() + entry->key->size();
		if (entry->idle_bytes > limit / LARGEST) {
			// Not by the key itself, which goes with its entry.
			entries.erase(entries.find(*entry->key));
			return;
		}
		idle_total += entry->idle_bytes;
		entry->place = idle.insert(idle.end(), entry.get());
		while (idle_total > limit) {
			Entry &oldest = *idle.front();
			forget_idle(oldest);
			entries.erase(entries.find(*oldest.key));
		}
	}
	/// After a change of the fonts or of the screen. What is shown keeps its text until the engine shapes it again.
	void clear() {
		for (auto &[key, entry] : entries) {
			entry->key = nullptr;
		}
		idle.clear();
		idle_total = 0;
		entries.clear();
	}
	size_t idle_bytes() const { return idle_total; }
	size_t size() const { return entries.size(); }

private:
	/// One long text, such as an answer that grows with each word, does not push out everything else.
	static constexpr size_t LARGEST = 16;

	std::unordered_map<std::string, Use> entries;
	/// Texts without a user, the one that waits for the longest time first.
	std::list<Entry *> idle;
	size_t idle_total = 0;
	size_t limit;

	void forget_idle(Entry &entry) {
		idle_total -= entry.idle_bytes;
		idle.erase(entry.place);
	}
};

} // namespace godot
