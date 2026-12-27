import { FOOD_CATEGORIES, rupeesField, rupeesToPaise, type FoodCategory, type MyDish } from "@bseva/config";
import { radius } from "@bseva/tokens";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Image } from "react-native";
import { FormScreen, Labelled } from "@/components/food/FormScreen";
import { Failed, FoodImage, useFoodError } from "@/components/food/parts";
import { MediaPicker, type PickedMedia } from "@/components/MediaPicker";
import { ChoiceChips, ErrorBanner, Field, LoadingBlock, PrimaryButton } from "@/components/ui";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { confirmDestructiveAction } from "@/utils/actionFeedback";

export default function DishScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useI18n();
  const errorText = useFoodError();
  const isNew = id === "new";
  const q = useQuery({ queryKey: ["my-dishes"], queryFn: () => apiClient.myDishes(), enabled: !isNew });
  const dish = q.data?.find((d) => d.id === id);
  return (
    <FormScreen title={t(isNew ? "food.d.add" : "food.d.edit")}>
      {isNew || dish ? (
        <Form dish={dish ?? null} />
      ) : q.isPending ? (
        <LoadingBlock />
      ) : (
        <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} />
      )}
    </FormScreen>
  );
}

function Form({ dish }: { dish: MyDish | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const [name, setName] = useState(dish?.name ?? "");
  const [category, setCategory] = useState<FoodCategory>(dish?.category ?? "prasadam");
  const [price, setPrice] = useState(rupeesField(dish?.price_paise));
  const [portion, setPortion] = useState(dish?.portion ?? "");
  const [ingredients, setIngredients] = useState(dish?.ingredients ?? "");
  const [description, setDescription] = useState(dish?.description ?? "");
  const [photo, setPhoto] = useState<PickedMedia | null>(null);
  const [checked, setChecked] = useState(false);
  // Set once the dish is stored, so trying again after a failed photo changes it instead of adding a second one.
  const savedId = useRef(dish?.id ?? null);

  const paise = rupeesToPaise(price);
  const wrong = { name: name.trim().length < 2, price: !paise || paise < 100, ingredients: !ingredients.trim() };
  const bad = (key: keyof typeof wrong) => (checked && wrong[key] ? t("food.f.required") : null);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["my-dishes"] });
    void client.invalidateQueries({ queryKey: ["my-kitchen"] });
  };
  const save = useMutation({
    mutationFn: async () => {
      const body = { name, category, portion, ingredients, description, price_paise: paise ?? 0 };
      const saved = await apiClient.saveDish(savedId.current, body);
      savedId.current = saved.id;
      if (photo) await apiClient.uploadDishPhoto(saved.id, photo);
    },
    onSuccess: () => router.back(),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteDish(dish!.id),
    onSuccess: () => {
      router.back();
      refresh();
    },
  });

  return (
    <>
      <Field required label={t("food.d.name")} value={name} onChangeText={setName} maxLength={80} error={bad("name")} />
      <Labelled label={t("food.d.category")}>
        <ChoiceChips
          options={FOOD_CATEGORIES.map((c) => ({ id: c, label: t(`food.cat.${c}`) }))}
          value={category}
          onChange={(v) => setCategory(v as FoodCategory)}
        />
      </Labelled>
      <Field required label={t("food.d.price")} value={price} onChangeText={setPrice} keyboardType="decimal-pad" maxLength={9} error={bad("price")} />
      <Field label={t("food.d.portion")} value={portion} onChangeText={setPortion} maxLength={60} />
      <Field required label={t("food.d.ingredients")} value={ingredients} onChangeText={setIngredients} maxLength={500} multiline style={{ minHeight: 80 }} error={bad("ingredients")} />
      <Field label={t("food.d.description")} value={description} onChangeText={setDescription} maxLength={300} multiline style={{ minHeight: 70 }} />
      <Labelled label={t("food.d.photo")}>
        {photo ? (
          <Image source={{ uri: photo.uri }} style={{ width: "100%", height: 190, borderRadius: radius.md }} accessibilityLabel={t("food.d.photo")} />
        ) : dish?.photo_url ? (
          <FoodImage url={dish.photo_url} width="100%" height={190} label={dish.name} />
        ) : null}
        <MediaPicker onPicked={setPhoto} />
      </Labelled>
      <ErrorBanner message={checked && Object.values(wrong).some(Boolean) ? t("food.f.fillAll") : errorText(save.error ?? remove.error)} />
      <PrimaryButton
        title={t("common.save")}
        loading={save.isPending}
        onPress={() => {
          setChecked(true);
          if (!Object.values(wrong).some(Boolean)) save.mutate();
        }}
      />
      {dish ? (
        <PrimaryButton
          title={t("food.d.delete")}
          variant="ghost"
          loading={remove.isPending}
          onPress={() =>
            confirmDestructiveAction(t("food.d.delete"), t("food.d.deleteAsk"), t("food.d.delete"), () => remove.mutate(), t("common.cancel"))
          }
        />
      ) : null}
    </>
  );
}
