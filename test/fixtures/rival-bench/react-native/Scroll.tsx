// The lists of `packages/dom/bench/scroll.vue` with React Native, 200 entries each. `all` has every card on the page.
// `cells` and `rows` have only those near the screen, here with `FlatList`, which React Native recommends for them.
import { memo } from 'react'
import {
  FlatList,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'

export type Mode = 'all' | 'cells' | 'rows'
const ENTRIES = Array.from({ length: 200 }, (_, index) => index)

const styles = StyleSheet.create({
  list: { flex: 1, backgroundColor: '#f8f8f8' },
  cell: { height: 132, paddingHorizontal: 16, paddingTop: 12 },
  card: {
    height: 120,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 8,
    backgroundColor: '#ffffff',
    boxShadow:
      '0px 4px 6px -1px rgba(0,0,0,0.1), 0px 2px 4px -2px rgba(0,0,0,0.1)',
  },
  picture: { width: 72, height: 96, borderRadius: 8 },
  texts: { flex: 1, minWidth: 0 },
  title: {
    fontFamily: 'Inter-SemiBold',
    fontSize: 16,
    lineHeight: 24,
    color: '#18181b',
  },
  name: {
    fontFamily: 'Inter-Regular',
    fontSize: 16,
    lineHeight: 24,
    color: '#18181b',
  },
  text: {
    fontFamily: 'Inter-Regular',
    fontSize: 14,
    lineHeight: 20,
    color: '#18181b99',
  },
  button: {
    height: 32,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 4,
    backgroundColor: '#422ad5',
  },
  label: { fontFamily: 'Inter-SemiBold', fontSize: 12, color: '#e0e7ff' },
  row: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#eeeeee',
    backgroundColor: '#ffffff',
  },
  plus: { fontFamily: 'Inter-SemiBold', fontSize: 16, color: '#00d390' },
  minus: { fontFamily: 'Inter-SemiBold', fontSize: 16, color: '#ff627d' },
})

const Card = memo(function Card({
  index,
  pictures,
}: {
  index: number
  pictures: string
}) {
  return (
    <View style={styles.cell}>
      <View style={styles.card}>
        <Image
          style={styles.picture}
          source={{ uri: `${pictures}/${index}.webp` }}
        />
        <View style={styles.texts}>
          <Text
            numberOfLines={1}
            style={styles.title}
          >{`Item number ${index + 1}`}</Text>
          <Text numberOfLines={2} style={styles.text}>
            A short description of this item, long enough to fill two lines of
            the card
          </Text>
        </View>
        <Pressable style={styles.button}>
          <Text style={styles.label}>Open</Text>
        </Pressable>
      </View>
    </View>
  )
})

const Line = memo(function Line({ index }: { index: number }) {
  return (
    <View style={styles.row}>
      <View style={styles.texts}>
        <Text
          numberOfLines={1}
          style={styles.name}
        >{`Item number ${index + 1}`}</Text>
        <Text
          style={styles.text}
        >{`Day ${((index * 7) % 28) + 1}, ${index % 24}:${10 + (index % 50)}`}</Text>
      </View>
      <Text
        style={index % 3 ? styles.plus : styles.minus}
      >{`${index % 3 ? '+' : '-'}${((index * 13) % 400) + 1}`}</Text>
    </View>
  )
})

export function Scroll({ mode, pictures }: { mode: Mode; pictures: string }) {
  if (mode === 'all')
    return (
      <ScrollView style={styles.list}>
        {ENTRIES.map((index) => (
          <Card key={index} index={index} pictures={pictures} />
        ))}
      </ScrollView>
    )
  const height = mode === 'rows' ? 64 : 132
  return (
    <FlatList
      style={styles.list}
      data={ENTRIES}
      keyExtractor={String}
      getItemLayout={(_, index) => ({
        length: height,
        offset: height * index,
        index,
      })}
      renderItem={({ item }) =>
        mode === 'rows' ? (
          <Line index={item} />
        ) : (
          <Card index={item} pictures={pictures} />
        )
      }
    />
  )
}
