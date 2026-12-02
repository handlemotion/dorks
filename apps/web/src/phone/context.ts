import { createContext, useContext } from 'react'

export const PhoneContext = createContext(false)
export const usePhoneThread = () => useContext(PhoneContext)
