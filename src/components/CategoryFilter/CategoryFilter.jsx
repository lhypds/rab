import { useTranslation } from "react-i18next";
import { Select } from "../../ui/index.js";
import { categoriesFor } from "../../utils/categories.js";
import { useAuth } from "../AuthProvider/index.js";
import CategoryIcon from "../CategoryIcon/index.js";
import styles from "./filter.module.css";

// The categories a list can be narrowed to. The grown-up ones are among them
// only where `adult` (see categories.js).
export function categoriesOf(adult = false) {
  return categoriesFor(adult);
}

// The dropdown over a list: which category of it is shown, "" for all of
// them. Each leads with its own mark, as on the map.
// `kinds`, where it is given, is what the list holds before it is narrowed:
// each thing's category, or its categories as a list. Each row then says how
// many it has after its name, in grey brackets — not in the closed box, which
// says only which is picked — and they are set out by that number, the most
// first, the ones with none after them in the order they are always in, as on
// the map. "All categories" stays at the head.
export default function CategoryFilter({ value, onChange, kinds = null }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const held = new Map();
  for (const kind of kinds ?? []) {
    for (const slug of Array.isArray(kind) ? kind : [kind]) {
      if (slug) held.set(slug, (held.get(slug) ?? 0) + 1);
    }
  }
  const countOf = (slug) => (slug === "" ? (kinds?.length ?? 0) : (held.get(slug) ?? 0));
  const slugs = categoriesOf(Boolean(user?.adult))
    .map((slug, index) => ({ slug, index }))
    .sort((a, b) => countOf(b.slug) - countOf(a.slug) || a.index - b.index)
    .map(({ slug }) => slug);
  const options = ["", ...(kinds ? slugs : categoriesOf(Boolean(user?.adult)))].map((slug) => {
    const name = slug ? t(`category.${slug}`, slug) : t("map.allCategories");
    const label = (
      <span className={styles.name}>
        <CategoryIcon category={slug} />
        {name}
      </span>
    );
    if (!kinds) return { value: slug, label, text: name };
    return {
      value: slug,
      short: label,
      label: (
        <span className={styles.name}>
          {label}
          {countOf(slug) > 0 && <span className={styles.count}>({countOf(slug)})</span>}
        </span>
      ),
      text: name,
    };
  });
  return (
    <div className={styles.row}>
      <Select
        className={styles.select}
        fit
        label={t("item.category")}
        value={value}
        onChange={onChange}
        options={options}
        searchPlaceholder={t("item.categorySearch")}
        emptyLabel={t("item.categoryNoMatch")}
      />
    </div>
  );
}
