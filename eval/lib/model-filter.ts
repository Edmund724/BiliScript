export function filterAvailableModels(
  modelsApiResponse: unknown,
  wanted: string[]
): string[] {
  if (modelsApiResponse == null || typeof modelsApiResponse !== "object" || !("data" in modelsApiResponse)) return [];
  const data = modelsApiResponse.data;
  if (!Array.isArray(data)) return [];

  const availableIds = new Set(
    data
      .map((entry) => (entry != null && typeof entry === "object" && "id" in entry ? entry.id : undefined))
      .filter((id): id is string => typeof id === "string")
  );

  return wanted.filter((model) => availableIds.has(model));
}
