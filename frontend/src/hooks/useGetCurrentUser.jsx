import axios from 'axios'
import { useEffect } from 'react'
import { serverUrl } from '../config'
import { useDispatch } from 'react-redux'
import { setUserData, setLoading } from '../redux/user.Slice'
import { store } from '../redux/store'

function useGetCurrentUser() {
  const dispatch = useDispatch()

  useEffect(() => {
    const fetchUser = async () => {
      try {
        dispatch(setLoading(true))

        const result = await axios.get(`${serverUrl}/api/user/current`, {
          withCredentials: true,
        })

        console.log("API Response:", result.data)
        
        const userData = result.data.user || result.data
        dispatch(setUserData(userData))

      } catch (error) {
        console.error("Error fetching current user:", error)
        // A late 401 from the initial session check must not erase a login
        // or signup that completed while this request was in flight.
        if (!store.getState().user.userData) dispatch(setUserData(null))
      }
    }

    fetchUser()
  }, [dispatch]) 
}

export default useGetCurrentUser
