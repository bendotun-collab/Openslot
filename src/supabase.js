import {previewClient} from './preview'
export const preview=import.meta.env.VITE_ALLOW_PRACTICE==='true' && new URLSearchParams(location.search).get('demo')==='1'
import {createClient} from '@supabase/supabase-js';
const url=import.meta.env.VITE_SUPABASE_URL,key=import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabase=preview?previewClient():url&&key?createClient(url,key):null;
