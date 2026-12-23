import { useState, useEffect, useCallback, useRef } from "react";
import BillingContext from "./BillingContext.js";
import { useAuth } from "./AuthStates";

export const BillingProvider = ({ children }) => {
  const { user } = useAuth();
  const [customerPhone, setCustomerPhone] = useState("");
  const [customer, setCustomer] = useState(null);
  const [customerAddress, setCustomerAddress] = useState("");
  const [doctorName, setDoctorName] = useState("");
  const [doctorMobile, setDoctorMobile] = useState("");
  const [rateIncludesGst, setRateIncludesGst] = useState(false);
  const [taxType, setTaxType] = useState("CGST_SGST");
  const [extraCharges, setExtraCharges] = useState("");
  const [cart, setCart] = useState([]);
  const [discount, setDiscount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [activeInvoiceNumber, setActiveInvoiceNumber] = useState("");
  const [invoiceGenerated, setInvoiceGenerated] = useState(false);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [currentSaleId, setCurrentSaleId] = useState(null);
  const [minRows, setMinRows] = useState(5);

  const orgId =
    user?.organization && typeof user.organization === "object"
      ? user.organization._id || ""
      : user?.organization || "";
  const identityKey = user ? `${user._id || ""}:${orgId}` : null;
  const prevIdentityRef = useRef(identityKey);

  const resetBillingSession = useCallback(() => {
    setCustomerPhone("");
    setCustomer(null);
    setCustomerAddress("");
    setDoctorName("");
    setDoctorMobile("");
    setRateIncludesGst(false);
    setTaxType("CGST_SGST");
    setExtraCharges("");
    setCart([]);
    setDiscount(0);
    setPaymentMethod("Cash");
    setActiveInvoiceNumber("");
    setInvoiceGenerated(false);
    setShowInvoiceModal(false);
    setCurrentSaleId(null);
    setMinRows(5);
  }, []);

  useEffect(() => {
    if (prevIdentityRef.current !== identityKey) {
      prevIdentityRef.current = identityKey;
      const rafId = window.requestAnimationFrame(() => {
        resetBillingSession();
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [identityKey, resetBillingSession]);

  return (
    <BillingContext.Provider
      value={{
        customerPhone,
        setCustomerPhone,
        customer,
        setCustomer,
        customerAddress,
        setCustomerAddress,
        doctorName,
        setDoctorName,
        doctorMobile,
        setDoctorMobile,
        rateIncludesGst,
        setRateIncludesGst,
        taxType,
        setTaxType,
        extraCharges,
        setExtraCharges,
        cart,
        setCart,
        discount,
        setDiscount,
        paymentMethod,
        setPaymentMethod,
        activeInvoiceNumber,
        setActiveInvoiceNumber,
        invoiceGenerated,
        setInvoiceGenerated,
        showInvoiceModal,
        setShowInvoiceModal,
        currentSaleId,
        setCurrentSaleId,
        minRows,
        setMinRows,
        resetBillingSession,
      }}
    >
      {children}
    </BillingContext.Provider>
  );
};
