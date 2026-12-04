
import { Order, GalleryImage } from '../types';
import { supabase } from './supabase';

const ORDERS_KEY = 'sweettrack_orders';
const GALLERY_KEY = 'sweettrack_gallery';
const SETTINGS_KEY = 'sweettrack_settings';

let memoryOrdersCache: Order[] = [];

const persistOrdersLocally = (orders: Order[]) => {
  memoryOrdersCache = orders;
  try {
    localStorage.setItem(ORDERS_KEY, JSON.stringify(orders));
  } catch (error) {
    console.warn('LocalStorage full, retrying without large inspiration images:', error);
    try {
      const compactOrders = orders.map(({ inspirationImage, ...rest }) => rest);
      localStorage.setItem(ORDERS_KEY, JSON.stringify(compactOrders));
    } catch (retryError) {
      console.warn('LocalStorage still full, keeping orders in memory only:', retryError);
    }
  }
};

// Helper to sync local storage with Supabase
export const syncWithSupabase = async () => {
  if (!supabase) {
    return getOrders();
  }

  // Sync Orders
  try {
    const { data: orders, error } = await supabase.from('orders').select('*');
    if (error) {
      console.warn('Orders sync skipped:', error.message || error);
    } else if (orders) {
      persistOrdersLocally(orders);
    }
  } catch (error) {
    console.warn('Orders sync unavailable:', error);
  }

  // Sync Gallery
  try {
    const { data: gallery, error } = await supabase.from('gallery').select('*');
    if (error) {
      console.warn('Gallery sync skipped:', error.message || error);
    } else if (gallery) {
      try {
        localStorage.setItem(GALLERY_KEY, JSON.stringify(gallery));
      } catch (e) {
        console.warn('Gallery LS full', e);
      }
    }
  } catch (error) {
    console.warn('Gallery sync unavailable:', error);
  }

  // Sync Settings
  try {
    const { data: settings, error } = await supabase.from('settings').select('*').maybeSingle();
    if (error) {
      console.warn('Settings sync skipped:', error.message || error);
    } else if (settings?.logoUrl) {
      localStorage.setItem(SETTINGS_KEY, settings.logoUrl);
    }
  } catch (error) {
    console.warn('Settings sync unavailable:', error);
  }

  return getOrders();
};

export const getOrders = (): Order[] => {
  try {
    const data = localStorage.getItem(ORDERS_KEY);
    const localOrders: Order[] = data ? JSON.parse(data) : [];
    if (memoryOrdersCache.length > 0) {
      const mergedMap = new Map<string, Order>();
      localOrders.forEach(o => mergedMap.set(o.id, o));
      memoryOrdersCache.forEach(o => mergedMap.set(o.id, o));
      return Array.from(mergedMap.values());
    }
    return localOrders;
  } catch (error) {
    console.warn('Failed to read orders from localStorage:', error);
    return memoryOrdersCache;
  }
};

export const getOrderById = async (orderId: string): Promise<Order | null> => {
  const localMatch = getOrders().find(o => o.id === orderId);
  if (localMatch) {
    return localMatch;
  }

  if (!supabase) {
    return null;
  }

  try {
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .maybeSingle();

    if (!error && data) {
      const orders = getOrders();
      if (!orders.some(o => o.id === data.id)) {
        persistOrdersLocally([...orders, data as Order]);
      }
      return data as Order;
    }
  } catch (error) {
    console.warn('Unable to fetch order from Supabase:', error);
  }

  return null;
};

export const saveOrder = async (order: Order) => {
  // Always save locally and in memory first so invoice generation works immediately
  const orders = getOrders().filter(o => o.id !== order.id);
  orders.push(order);
  persistOrdersLocally(orders);

  if (!supabase) {
    return { success: true, synced: false };
  }

  // Save to Supabase
  try {
    const { error } = await supabase.from('orders').insert([order]);
    if (error) {
      console.warn('Supabase insert skipped:', error.message || error);

      // Handle missing column or other schema issues (e.g. 'distance' column missing)
      if (error.message?.includes('column') || error.code === '42703') {
        const { distance, ...orderWithoutDistance } = order;
        const { error: retryError } = await supabase.from('orders').insert([orderWithoutDistance]);
        if (!retryError) return { success: true, synced: true, note: 'Saved without distance info due to schema mismatch' };
      }

      // If it's a size issue or similar, try saving without the large image
      if (order.inspirationImage) {
        const { inspirationImage, ...orderWithoutImage } = order;
        const { error: retryError } = await supabase.from('orders').insert([orderWithoutImage]);
        if (!retryError) {
          return { success: true, synced: true, note: 'Saved without image due to size' };
        }
      }

      return { success: true, synced: false, error };
    }
    return { success: true, synced: true };
  } catch (error) {
    console.warn('Supabase saveOrder unavailable:', error);
    return { success: true, synced: false, error };
  }
};

export const updateOrderStatus = async (orderId: string, status: Order['status']) => {
  const orders = getOrders();
  const index = orders.findIndex(o => o.id === orderId);
  if (index !== -1) {
    orders[index].status = status;
    persistOrdersLocally(orders);

    if (!supabase) return;
    try {
      await supabase.from('orders').update({ status }).eq('id', orderId);
    } catch (error) {
      console.warn('Supabase updateOrderStatus unavailable:', error);
    }
  }
};

export const updateOrderPrice = async (orderId: string, totalPrice: number, deliveryFee: number) => {
  const orders = getOrders();
  const index = orders.findIndex(o => o.id === orderId);
  if (index !== -1) {
    orders[index].totalPrice = totalPrice;
    orders[index].deliveryFee = deliveryFee;
    persistOrdersLocally(orders);

    if (!supabase) return;
    try {
      await supabase.from('orders').update({ totalPrice, deliveryFee }).eq('id', orderId);
    } catch (error) {
      console.warn('Supabase updateOrderPrice unavailable:', error);
    }
  }
};

export const deleteOrder = async (orderId: string) => {
  const orders = getOrders();
  const filtered = orders.filter(o => o.id !== orderId);
  persistOrdersLocally(filtered);

  if (!supabase) return;
  try {
    await supabase.from('orders').delete().eq('id', orderId);
  } catch (error) {
    console.warn('Supabase deleteOrder unavailable:', error);
  }
};

// Gallery Methods
export const getGalleryImages = (): GalleryImage[] => {
  try {
    const data = localStorage.getItem(GALLERY_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
};

export const addGalleryImage = async (image: GalleryImage) => {
  const images = getGalleryImages();
  images.unshift(image); // Add to beginning
  try {
    localStorage.setItem(GALLERY_KEY, JSON.stringify(images));
  } catch (e) {
    console.warn('Gallery LS full', e);
  }

  if (!supabase) return;
  try {
    await supabase.from('gallery').insert([image]);
  } catch (error) {
    console.warn('Supabase addGalleryImage unavailable:', error);
  }
};

export const deleteGalleryImage = async (id: string) => {
  const images = getGalleryImages();
  const filtered = images.filter(img => img.id !== id);
  try {
    localStorage.setItem(GALLERY_KEY, JSON.stringify(filtered));
  } catch (e) {
    console.warn('Gallery LS error', e);
  }

  if (!supabase) return;
  try {
    await supabase.from('gallery').delete().eq('id', id);
  } catch (error) {
    console.warn('Supabase deleteGalleryImage unavailable:', error);
  }
};

// Settings Methods
export const getLogoUrl = (): string | null => {
  return localStorage.getItem(SETTINGS_KEY);
};

export const saveLogoUrl = async (url: string) => {
  try {
    localStorage.setItem(SETTINGS_KEY, url);
  } catch (e) {
    console.warn('Settings LS error', e);
  }

  if (!supabase) return;
  try {
    // Upsert settings (assuming a single record with id 1)
    await supabase.from('settings').upsert({ id: 1, logoUrl: url });
  } catch (error) {
    console.warn('Supabase saveLogoUrl unavailable:', error);
  }
};
