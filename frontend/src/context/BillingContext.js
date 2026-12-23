import { createContext, useContext } from "react";

const BillingContext = createContext(null);

export const useBilling = () => {
  const ctx = useContext(BillingContext);
  if (!ctx) {
    throw new Error("useBilling must be used within a BillingProvider");
  }
  return ctx;
};

export default BillingContext;
