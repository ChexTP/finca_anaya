export const withoutIssuerIdentity = (terms) => {
  if (!terms || typeof terms !== "object" || Array.isArray(terms)) return {};
  const { company, taxId, bankDetails, bankCountry, bankName, swiftCode,
    accountNumber, beneficiaryName, beneficiaryTaxId, ...rest } = terms;
  return rest;
};
