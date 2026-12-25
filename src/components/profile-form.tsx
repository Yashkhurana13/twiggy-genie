'use client';
import styles from './profile-form.module.css';
import { Button, Chip, VegMark } from './ui';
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
type FieldsProps = { value: ProfileFields; onChange: (value: ProfileFields) => void; disabled: boolean };
const dietNames = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
const dietNotes = { veg: 'No meat or eggs', jain: 'Vegetarian, without root vegetables', eggetarian: 'Vegetarian food and eggs', nonveg: 'All food types' };
export function FoodPreferences({ value, onChange, disabled }: FieldsProps) {
  return <fieldset className={styles.fields} disabled={disabled}>
    <fieldset aria-label="Diet"><legend>Diet</legend><div className={styles.diets}>{DIETS.map(diet => <Button key={diet} variant="secondary" disabled={disabled} className={`${styles.diet} ${value.diet === diet ? styles.selected : ''}`} aria-pressed={value.diet === diet} onClick={() => onChange({ ...value, diet })}>
      <VegMark type={diet === 'nonveg' ? 'nonveg' : diet === 'eggetarian' ? 'egg' : 'veg'} /><span><strong>{dietNames[diet]}</strong><span>{dietNotes[diet]}</span></span>
    </Button>)}</div></fieldset>
    <fieldset className={styles.allergies}><legend>Allergies (leave empty if none)</legend><div>{ALLERGENS.map(allergen => <Chip key={allergen} disabled={disabled} selected={value.allergens.includes(allergen)} onClick={() => onChange({ ...value, allergens: value.allergens.includes(allergen) ? value.allergens.filter(a => a !== allergen) : [...value.allergens, allergen] })}>{allergen === 'tree_nut' ? 'tree nuts' : allergen.replace('_', ' ')}</Chip>)}</div></fieldset>
    <label>Usual budget (₹, optional)<input type="number" min="0" max="2147483647" step="1" value={value.defaultBudget ?? ''} onChange={e => onChange({ ...value, defaultBudget: e.target.value === '' ? null : Number(e.target.value) })} /></label>
  </fieldset>;
}
export default function ProfileForm({ value, onChange, disabled }: FieldsProps) {
  return <fieldset className={styles.fields} disabled={disabled}>
    <label>City<select value={value.city} onChange={e => onChange({ ...value, city: e.target.value as Profile['city'], lat: undefined, lng: undefined })}>{CITIES.map(city => <option key={city}>{city}</option>)}</select></label>
    <label>Delivery address<textarea required autoComplete="street-address" maxLength={500} rows={2} value={value.addressText} onChange={e => onChange({ ...value, addressText: e.target.value })} /></label>
    <FoodPreferences value={value} onChange={onChange} disabled={disabled} />
  </fieldset>;
}
