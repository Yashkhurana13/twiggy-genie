'use client';
import styles from './profile-form.module.css';
import type { SignUpInput } from '@/core/users';
import { ALLERGENS, CITIES, DIETS, type Profile } from '@/core/types';
export type ProfileFields = Pick<Profile, 'name' | 'diet' | 'allergens' | 'defaultBudget' | 'city' | 'addressText'> & { lat?: number; lng?: number };
export const defaultProfile: ProfileFields = { name: '', diet: 'veg', allergens: [], defaultBudget: null, city: 'Bengaluru', addressText: '' };
export function profileInput(value: ProfileFields): Omit<SignUpInput, 'email' | 'password'> {
  return {
    name: value.name, diet: value.diet, allergens: value.allergens, budget: value.defaultBudget,
    city: value.city, address_text: value.addressText,
    ...(value.lat !== undefined && value.lng !== undefined ? { lat: value.lat, lng: value.lng } : {}),
  };
}
export default function ProfileForm({ value, onChange, disabled }: { value: ProfileFields; onChange: (value: ProfileFields) => void; disabled: boolean }) {
  return <fieldset className={styles.fields} disabled={disabled}>
    <label>Name<input autoComplete="name" required maxLength={100} value={value.name} onChange={e => onChange({ ...value, name: e.target.value })} /></label>
    <div className="field-pair"><label>City<select value={value.city} onChange={e => onChange({ ...value, city: e.target.value as Profile['city'], lat: undefined, lng: undefined })}>{CITIES.map(city => <option key={city}>{city}</option>)}</select></label>
      <label>Diet<select value={value.diet} onChange={e => onChange({ ...value, diet: e.target.value as Profile['diet'] })}>{DIETS.map(diet => <option value={diet} key={diet}>{({ veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' })[diet]}</option>)}</select></label></div>
    <label>Delivery address<textarea required autoComplete="street-address" maxLength={500} rows={2} value={value.addressText} onChange={e => onChange({ ...value, addressText: e.target.value })} /></label>
    <label>Usual budget (₹, optional)<input type="number" min="0" max="2147483647" step="1" value={value.defaultBudget ?? ''} onChange={e => onChange({ ...value, defaultBudget: e.target.value === '' ? null : Number(e.target.value) })} /></label>
    <fieldset className="allergen-fields"><legend>Allergies · leave clear if none</legend><div className="allergen-grid">{ALLERGENS.map(allergen => <label key={allergen}><input type="checkbox" checked={value.allergens.includes(allergen)} onChange={e => onChange({ ...value, allergens: e.target.checked ? [...value.allergens, allergen] : value.allergens.filter(a => a !== allergen) })} />{allergen.replace('_', ' ')}</label>)}</div></fieldset>
  </fieldset>;
}
