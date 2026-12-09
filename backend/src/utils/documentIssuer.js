export const withoutIssuerIdentity = (terms) => {
  if (!terms || typeof terms !== "object" || Array.isArray(terms)) return {};
  const { company, taxId, ...rest } = terms;
  return rest;
};
