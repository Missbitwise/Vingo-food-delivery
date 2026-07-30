import { createSlice } from "@reduxjs/toolkit";

const ownerSlice = createSlice({
  name: "owner",
  initialState: {
    myShopData: null,
    loading: true, 
  },
  reducers: {
    setMyShopData: (state, action) => {
      state.myShopData = action.payload?.shop || action.payload;
      state.loading = false;
    },
    setLoading: (state, action) => {
      state.loading = action.payload;
    }
  }
});

export const { setMyShopData, setLoading } = ownerSlice.actions;
export default ownerSlice.reducer;
