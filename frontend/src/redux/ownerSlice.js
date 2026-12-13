import { createSlice } from "@reduxjs/toolkit";

const ownerSlice = createSlice({
  name: "owner",
  initialState: {
    myShopData: null,
    loading: true,
    error: null,
  },
  reducers: {
    setMyShopData: (state, action) => {
      state.myShopData = action.payload?.shop || action.payload;
      state.loading = false;
      state.error = null;
    },
    setLoading: (state, action) => {
      state.loading = action.payload;
      if (action.payload) state.error = null;
    },
    setMyShopError: (state, action) => {
      state.error = action.payload;
      state.loading = false;
    },
  },
});

export const { setMyShopData, setLoading, setMyShopError } = ownerSlice.actions;
export default ownerSlice.reducer;
